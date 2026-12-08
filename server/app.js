import express from "express";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { createServer as createViteServer } from "vite";
import {
  STATION_INFO,
  db,
  generateId,
  hashPassword,
  initDatabase,
  logActivity,
  verifyPassword
} from "./db.js";
import {
  estimateMinutes,
  formatDistance,
  optimizeDeliveryRoute
} from "../src/lib/routeOptimizer.js";

const app = express();
app.use(express.json({ limit: "2mb" }));

function asyncHandler(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

async function getAuthUser(req) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) return null;
  const token = authHeader.slice(7).trim();
  if (!token) return null;
  const row = await db.get(
    `SELECT u.id, u.name, u.username, u.role, u.phone as contact_number, u.phone, u.email,
            COALESCE(NULLIF(TRIM(u.availability), ''), 'Available') as availability,
            COALESCE(NULLIF(TRIM(u.vehicle_type), ''), 'Tricycle') as vehicle_type,
            COALESCE(u.min_load_capacity, 1) as min_load_capacity,
            COALESCE(u.max_load_capacity, 10) as max_load_capacity,
            u.status, s.expires_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token = ?`,
    [token]
  );
  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    await db.run("DELETE FROM sessions WHERE token = ?", [token]);
    return null;
  }
  if (row.status !== "active") return null;
  if (row.role === "Driver") {
    await db.run("DELETE FROM sessions WHERE token = ?", [token]);
    return null;
  }
  return {
    id: row.id,
    name: row.name,
    username: row.username,
    role: row.role,
    contact_number: row.contact_number || row.phone || "",
    phone: row.phone || "",
    email: row.email || "",
    availability: row.availability || "Available",
    vehicle_type: row.vehicle_type || "Tricycle",
    min_load_capacity: Number(row.min_load_capacity ?? 1),
    max_load_capacity: Number(row.max_load_capacity ?? 10),
    status: row.status
  };
}

async function requireAuth(req, res, next) {
  try {
    const user = await getAuthUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required." });
      return;
    }
    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
}

function requireAdmin(req, res, next) {
  if (req.user?.role !== "Administrator") {
    res.status(403).json({ error: "Administrator permission required." });
    return;
  }
  next();
}

function requireStaff(req, res, next) {
  if (req.user?.role !== "Staff" && req.user?.role !== "Administrator") {
    res.status(403).json({ error: "Staff permissions required." });
    return;
  }
  next();
}

function requireDeliveryAccess(req, res, next) {
  if (!["Driver", "Staff", "Administrator"].includes(req.user?.role)) {
    res.status(403).json({ error: "Delivery permissions required." });
    return;
  }
  next();
}

const MANAGEABLE_ROLES = new Set(["Staff", "Driver"]);
const VALID_DRIVER_AVAILABILITY = new Set(["Available", "On Delivery", "On Break", "Off Duty"]);
const DEFAULT_VEHICLE_TYPE = "Tricycle";
const DEFAULT_MIN_LOAD_CAPACITY = 1;
const DEFAULT_MAX_LOAD_CAPACITY = 10;
const AVAILABILITY_SORT_ORDER = {
  Available: 0,
  "On Delivery": 1,
  "On Break": 2,
  "Off Duty": 3
};

function computeOrderLoadUnits(items) {
  if (!Array.isArray(items) || items.length === 0) return 0;
  let waterUnits = 0;
  let totalUnits = 0;
  for (const it of items) {
    const qty = Math.max(0, Number(it?.quantity || 0));
    totalUnits += qty;
    const isWaterOrContainer =
      Number(it?.is_water) === 1 ||
      Number(it?.requires_container_swap) === 1 ||
      /container|gallon|gal|water|refill|bottle|jug/i.test(
        `${it?.product_name || ""} ${it?.unit || ""}`
      );
    if (isWaterOrContainer) {
      waterUnits += qty;
    }
  }
  if (waterUnits > 0) return Math.round(waterUnits);
  return totalUnits > 0 ? Math.max(1, Math.round(totalUnits)) : 0;
}

function computeDriverLoadStatus(currentLoad, minCap, maxCap) {
  if (currentLoad <= 0) return "Empty";
  if (currentLoad > maxCap) return "Over Max";
  if (currentLoad === maxCap) return "Full";
  if (currentLoad < minCap) return "Below Min";
  return "Ready";
}

function parseCapacityPayload(body, fallback = {}) {
  const vehicleType =
    String(body?.vehicle_type ?? fallback.vehicle_type ?? DEFAULT_VEHICLE_TYPE).trim() ||
    DEFAULT_VEHICLE_TYPE;
  if (vehicleType.length > 100) {
    return { error: "Vehicle or transport name must be 100 characters or less." };
  }
  const minRaw = body?.min_load_capacity ?? fallback.min_load_capacity ?? DEFAULT_MIN_LOAD_CAPACITY;
  const maxRaw = body?.max_load_capacity ?? fallback.max_load_capacity ?? DEFAULT_MAX_LOAD_CAPACITY;
  const minLoad = Math.floor(Number(minRaw));
  const maxLoad = Math.floor(Number(maxRaw));
  if (!Number.isFinite(minLoad) || minLoad < 0) {
    return { error: "Minimum load capacity must be 0 or more." };
  }
  if (!Number.isFinite(maxLoad) || maxLoad < 1) {
    return { error: "Maximum load capacity must be at least 1." };
  }
  if (minLoad > maxLoad) {
    return { error: "Minimum load cannot be higher than maximum load." };
  }
  return { vehicleType, minLoad, maxLoad };
}

const CODE_TARGETS = {
  products: new Set(["code"]),
  sales: new Set(["transaction_number"]),
  orders: new Set(["order_number"])
};

async function nextCode(prefix, table, column) {
  if (!CODE_TARGETS[table]?.has(column)) {
    throw new Error("Invalid code generation target.");
  }
  const rows = await db.all(`SELECT ${column} as code_val FROM ${table}`);
  let maxNum = 0;
  for (const r of rows) {
    if (r && r.code_val) {
      const match = String(r.code_val).match(/(\d+)$/);
      if (match) {
        const val = Number(match[1]);
        if (!Number.isNaN(val) && val > maxNum) maxNum = val;
      }
    }
  }
  return `${prefix}-${new Date().getFullYear()}-${String(maxNum + 1).padStart(4, "0")}`;
}

// -------------------------------------------------------------
// Public & Station Info Routes
// -------------------------------------------------------------
async function getStationInfo() {
  const setting = await db.get("SELECT * FROM settings WHERE id = 'set_station_main'");
  let coords = { lat: STATION_INFO.lat, lng: STATION_INFO.lng };
  if (setting?.coordinates_json) {
    try {
      const parsed = JSON.parse(setting.coordinates_json);
      if (parsed.lat !== undefined && !Number.isNaN(Number(parsed.lat))) coords.lat = Number(parsed.lat);
      if (parsed.lng !== undefined && !Number.isNaN(Number(parsed.lng))) coords.lng = Number(parsed.lng);
    } catch {}
  }
  return {
    ...STATION_INFO,
    ...(setting || {}),
    name: setting?.station_name || STATION_INFO.name,
    address: setting?.address || STATION_INFO.address,
    contact: setting?.contact_number || STATION_INFO.contact,
    lat: coords.lat,
    lng: coords.lng
  };
}

async function getDeliveryDrivers() {
  const [driverRows, unsplitOrderRows, activeBatchRows] = await Promise.all([
    db.all(
      `SELECT id, name, username, phone,
              COALESCE(NULLIF(TRIM(availability), ''), 'Available') as availability,
              COALESCE(NULLIF(TRIM(vehicle_type), ''), 'Tricycle') as vehicle_type,
              COALESCE(min_load_capacity, 1) as min_load_capacity,
              COALESCE(max_load_capacity, 10) as max_load_capacity
         FROM users
        WHERE status = 'active' AND role = 'Driver' AND TRIM(COALESCE(name, '')) != ''
        ORDER BY name ASC`
    ),
    db.all(
      `SELECT o.id as order_id, LOWER(TRIM(o.assigned_personnel)) as driver_key,
              oi.quantity, oi.is_water, oi.requires_container_swap, oi.product_name, oi.unit
         FROM orders o
         LEFT JOIN order_items oi ON oi.order_id = o.id
        WHERE o.order_type = 'Delivery'
          AND o.status IN ('Pending', 'Preparing', 'Out for Delivery')
          AND TRIM(COALESCE(o.assigned_personnel, '')) != ''
          AND NOT EXISTS (SELECT 1 FROM delivery_batches db2 WHERE db2.order_id = o.id)`
    ),
    db.all(
      `SELECT b.id as batch_id, b.order_id, b.batch_number, b.batch_load_units,
              LOWER(TRIM(b.assigned_personnel)) as driver_key
         FROM delivery_batches b
         JOIN orders o ON o.id = b.order_id
        WHERE o.order_type = 'Delivery'
          AND b.status IN ('Pending', 'Preparing', 'Out for Delivery')
          AND TRIM(COALESCE(b.assigned_personnel, '')) != ''
        ORDER BY b.batch_number ASC`
    )
  ]);

  const driverOrdersMap = new Map();
  for (const row of unsplitOrderRows) {
    if (!row?.driver_key || !row?.order_id) continue;
    const dKey = String(row.driver_key);
    if (!driverOrdersMap.has(dKey)) {
      driverOrdersMap.set(dKey, new Map());
    }
    const ordersMap = driverOrdersMap.get(dKey);
    if (!ordersMap.has(row.order_id)) {
      ordersMap.set(row.order_id, []);
    }
    if (row.quantity !== null && row.quantity !== undefined) {
      ordersMap.get(row.order_id).push(row);
    }
  }

  // Group active split batches per driver & parent order so multi-trip rounds count the current active trip load
  const driverBatchesByOrder = new Map();
  for (const b of activeBatchRows) {
    if (!b?.driver_key || !b?.order_id) continue;
    const dKey = String(b.driver_key);
    if (!driverBatchesByOrder.has(dKey)) {
      driverBatchesByOrder.set(dKey, new Map());
    }
    const byOrd = driverBatchesByOrder.get(dKey);
    if (!byOrd.has(b.order_id)) {
      byOrd.set(b.order_id, []);
    }
    byOrd.get(b.order_id).push(b);
  }

  return driverRows
    .map((drv) => {
      const avail = VALID_DRIVER_AVAILABILITY.has(drv.availability) ? drv.availability : "Available";
      const key = String(drv.name || "").trim().toLowerCase();
      const ordersForDriver = driverOrdersMap.get(key);
      const batchesByOrd = driverBatchesByOrder.get(key);
      let activeDeliveries = 0;
      let currentLoad = 0;
      let queuedTrips = 0;
      let queuedLoad = 0;
      if (ordersForDriver) {
        activeDeliveries += ordersForDriver.size;
        for (const items of ordersForDriver.values()) {
          currentLoad += computeOrderLoadUnits(items);
        }
      }
      if (batchesByOrd) {
        for (const list of batchesByOrd.values()) {
          activeDeliveries += list.length;
          const sorted = [...list].sort((a, b) => Number(a.batch_number) - Number(b.batch_number));
          currentLoad += Math.max(0, Number(sorted[0]?.batch_load_units || 0));
          for (let i = 1; i < sorted.length; i++) {
            queuedTrips += 1;
            queuedLoad += Math.max(0, Number(sorted[i]?.batch_load_units || 0));
          }
        }
      }
      const minCap = Math.max(0, Number(drv.min_load_capacity ?? DEFAULT_MIN_LOAD_CAPACITY));
      const maxCap = Math.max(1, Number(drv.max_load_capacity ?? DEFAULT_MAX_LOAD_CAPACITY));
      return {
        id: drv.id,
        name: drv.name,
        username: drv.username,
        phone: drv.phone || "",
        availability: avail,
        vehicle_type: drv.vehicle_type || DEFAULT_VEHICLE_TYPE,
        min_load_capacity: minCap,
        max_load_capacity: maxCap,
        active_deliveries: activeDeliveries,
        current_load: currentLoad,
        queued_trips: queuedTrips,
        queued_load: queuedLoad,
        remaining_capacity: Math.max(0, maxCap - currentLoad),
        load_status: computeDriverLoadStatus(currentLoad, minCap, maxCap)
      };
    })
    .sort((a, b) => {
      const rankDiff = (AVAILABILITY_SORT_ORDER[a.availability] ?? 9) - (AVAILABILITY_SORT_ORDER[b.availability] ?? 9);
      if (rankDiff !== 0) return rankDiff;
      return String(a.name || "").localeCompare(String(b.name || ""));
    });
}

async function checkDriverCapacityForAssignment(driverName, targetId, orderItems, overrideLoadUnits = null) {
  const cleanName = String(driverName || "").trim();
  if (!cleanName || cleanName.toLowerCase() === "unassigned") {
    return { allowed: true, isDriverAccount: false };
  }
  const drivers = await getDeliveryDrivers();
  const targetDriver = drivers.find(
    (d) => String(d.name || "").trim().toLowerCase() === cleanName.toLowerCase()
  );
  if (!targetDriver) {
    return { allowed: true, isDriverAccount: false };
  }

  const batchRow = targetId
    ? await db.get("SELECT id, order_id, batch_load_units, assigned_personnel, status FROM delivery_batches WHERE id = ?", [targetId])
    : null;

  const orderLoad = overrideLoadUnits !== null && overrideLoadUnits !== undefined
    ? Math.max(0, Number(overrideLoadUnits))
    : batchRow
    ? Math.max(0, Number(batchRow.batch_load_units || 0))
    : computeOrderLoadUnits(orderItems);

  let alreadyAssignedToSameDriver = false;
  let sameOrderMultiTrip = false;

  if (batchRow) {
    alreadyAssignedToSameDriver =
      ["Pending", "Preparing", "Out for Delivery"].includes(batchRow.status) &&
      String(batchRow.assigned_personnel || "").trim().toLowerCase() === cleanName.toLowerCase();

    if (!alreadyAssignedToSameDriver) {
      const otherBatchSameDriver = await db.get(
        `SELECT id, batch_load_units FROM delivery_batches
          WHERE order_id = ? AND id != ? AND LOWER(TRIM(assigned_personnel)) = LOWER(?)
            AND status IN ('Pending', 'Preparing', 'Out for Delivery')
          ORDER BY batch_number ASC LIMIT 1`,
        [batchRow.order_id, batchRow.id, cleanName]
      );
      if (otherBatchSameDriver) {
        sameOrderMultiTrip = true;
      }
    }
  } else if (targetId) {
    const existingOrder = await db.get("SELECT id, assigned_personnel, status FROM orders WHERE id = ?", [targetId]);
    alreadyAssignedToSameDriver =
      existingOrder &&
      ["Pending", "Preparing", "Out for Delivery"].includes(existingOrder.status) &&
      String(existingOrder.assigned_personnel || "").trim().toLowerCase() === cleanName.toLowerCase();
  }

  let projectedLoad = targetDriver.current_load + orderLoad;
  if (alreadyAssignedToSameDriver) {
    projectedLoad = targetDriver.current_load;
  } else if (sameOrderMultiTrip) {
    // Separate round/trip for an already-split order: only check whether this trip fits on top of other orders
    projectedLoad = Math.max(targetDriver.current_load, orderLoad);
  }

  return {
    allowed: projectedLoad <= targetDriver.max_load_capacity,
    overload: projectedLoad > targetDriver.max_load_capacity,
    belowMin: projectedLoad > 0 && projectedLoad < targetDriver.min_load_capacity,
    isDriverAccount: true,
    driver: targetDriver,
    orderLoad,
    projectedLoad
  };
}

async function getDeliveryPersonnelRoster() {
  const [driverRows, staffRows, orderRows, batchRows] = await Promise.all([
    db.all("SELECT DISTINCT name FROM users WHERE status = 'active' AND role = 'Driver' AND TRIM(COALESCE(name, '')) != '' ORDER BY name ASC"),
    db.all("SELECT DISTINCT name FROM users WHERE status = 'active' AND role = 'Staff' AND TRIM(COALESCE(name, '')) != '' ORDER BY name ASC"),
    db.all("SELECT DISTINCT assigned_personnel as name FROM orders WHERE TRIM(COALESCE(assigned_personnel, '')) != '' AND LOWER(TRIM(assigned_personnel)) != 'unassigned' ORDER BY assigned_personnel ASC"),
    db.all("SELECT DISTINCT assigned_personnel as name FROM delivery_batches WHERE TRIM(COALESCE(assigned_personnel, '')) != '' AND LOWER(TRIM(assigned_personnel)) != 'unassigned' ORDER BY assigned_personnel ASC")
  ]);
  const names = new Set();
  for (const r of [...driverRows, ...staffRows, ...orderRows, ...batchRows]) {
    if (r?.name) names.add(String(r.name).trim());
  }
  return Array.from(names);
}

async function buildDeliveryRecords({ personnel = "", status = "", onlyActive = false, deliveryIds = null } = {}) {
  const [orders, allBatches, allItems] = await Promise.all([
    db.all("SELECT * FROM orders WHERE order_type = 'Delivery' ORDER BY date DESC, time DESC"),
    db.all("SELECT * FROM delivery_batches ORDER BY batch_number ASC, id ASC"),
    db.all("SELECT *, total as line_total FROM order_items")
  ]);

  const itemsByOrder = new Map();
  for (const it of allItems) {
    const key = String(it.order_id);
    if (!itemsByOrder.has(key)) itemsByOrder.set(key, []);
    itemsByOrder.get(key).push(it);
  }

  const batchesByOrder = new Map();
  for (const b of allBatches) {
    const key = String(b.order_id);
    if (!batchesByOrder.has(key)) batchesByOrder.set(key, []);
    batchesByOrder.get(key).push(b);
  }

  const records = [];
  for (const o of orders) {
    let lat = STATION_INFO.lat;
    let lng = STATION_INFO.lng;
    try {
      const parsed = JSON.parse(o.coordinates_json || "{}");
      if (Number.isFinite(Number(parsed.lat))) lat = Number(parsed.lat);
      if (Number.isFinite(Number(parsed.lng))) lng = Number(parsed.lng);
    } catch {}
    const items = itemsByOrder.get(String(o.id)) || [];
    const totalAmt = Number(o.total_amount || 0);
    const amountPaid = o.payment_status === "Paid" ? totalAmt : o.payment_status === "Partial" ? totalAmt / 2 : 0;
    const totalOrderLoad = computeOrderLoadUnits(items);
    const baseDeliveryNo = `DEL-${String(o.order_number || "").replace(/^ORD-/, "")}`;
    const orderBatches = batchesByOrder.get(String(o.id));

    if (orderBatches && orderBatches.length > 0) {
      for (const b of orderBatches) {
        records.push({
          id: b.id,
          delivery_no: `${baseDeliveryNo}-B${b.batch_number}`,
          order_id: o.id,
          order_no: o.order_number,
          batch_id: b.id,
          batch_number: Number(b.batch_number),
          total_batches: Number(b.total_batches),
          is_split_batch: true,
          total_order_load: totalOrderLoad,
          customer_id: o.customer_id,
          customer_name: o.customer_name,
          customer_contact: o.customer_phone,
          order_total: totalAmt,
          amount_paid: amountPaid,
          payment_status: o.payment_status,
          assigned_personnel: b.assigned_personnel || "Unassigned",
          delivery_vehicle: b.delivery_vehicle || "Tricycle",
          scheduled_datetime: b.requested_schedule || o.requested_schedule,
          status: b.status,
          address: o.delivery_address,
          barangay: o.barangay,
          lat,
          lng,
          notes: b.delivery_notes ?? o.delivery_notes,
          share_token: b.share_token || o.share_token || b.id,
          delivered_at: b.delivered_at,
          load_units: Number(b.batch_load_units || 0),
          items
        });
      }
    } else {
      records.push({
        id: o.id,
        delivery_no: baseDeliveryNo,
        order_id: o.id,
        order_no: o.order_number,
        batch_id: null,
        batch_number: 1,
        total_batches: 1,
        is_split_batch: false,
        total_order_load: totalOrderLoad,
        customer_id: o.customer_id,
        customer_name: o.customer_name,
        customer_contact: o.customer_phone,
        order_total: totalAmt,
        amount_paid: amountPaid,
        payment_status: o.payment_status,
        assigned_personnel: o.assigned_personnel || "Unassigned",
        delivery_vehicle: o.delivery_vehicle || "Tricycle",
        scheduled_datetime: o.requested_schedule,
        status: o.status,
        address: o.delivery_address,
        barangay: o.barangay,
        lat,
        lng,
        notes: o.delivery_notes,
        share_token: o.share_token || o.id,
        delivered_at: o.delivered_at,
        load_units: totalOrderLoad,
        items
      });
    }
  }

  return records.filter((d) => {
    if (onlyActive && !["Pending", "Preparing", "Out for Delivery"].includes(d.status)) {
      return false;
    }
    if (deliveryIds && deliveryIds.length > 0 && !deliveryIds.includes(String(d.id))) {
      return false;
    }
    if (personnel === "__unassigned__") {
      const p = String(d.assigned_personnel || "").trim().toLowerCase();
      if (p && p !== "unassigned") return false;
    } else if (personnel && personnel !== "All") {
      if (String(d.assigned_personnel || "").trim().toLowerCase() !== personnel.toLowerCase()) {
        return false;
      }
    }
    if (status && status !== "All" && d.status !== status) {
      return false;
    }
    return true;
  });
}

async function syncParentOrderStatusFromBatches(orderId, actorName = "System") {
  const batches = await db.all("SELECT * FROM delivery_batches WHERE order_id = ? ORDER BY batch_number ASC", [orderId]);
  if (!batches || batches.length === 0) return;
  const order = await db.get("SELECT * FROM orders WHERE id = ?", [orderId]);
  if (!order) return;

  const nonCancelled = batches.filter((b) => b.status !== "Cancelled");
  let nextStatus = "Pending";
  let deliveredAt = null;

  if (nonCancelled.length === 0) {
    nextStatus = "Cancelled";
    if (order.status !== "Cancelled") {
      const items = await db.all("SELECT * FROM order_items WHERE order_id = ?", [orderId]);
      const nowIso = new Date().toISOString();
      for (const item of items) {
        const prod = await db.get("SELECT stock FROM products WHERE id = ?", [item.product_id]);
        if (prod) {
          const prevStock = Number(prod.stock || 0);
          const qty = Number(item.quantity || 0);
          const nextStock = prevStock + qty;
          await db.run("UPDATE products SET stock = ? WHERE id = ?", [nextStock, item.product_id]);
          await db.run(
            `INSERT INTO stock_movements (id, date, product_id, product_name, movement_type, quantity, previous_stock, new_stock, reference_no, supplier_or_party, staff_name, notes)
             VALUES (?, ?, ?, ?, 'order_cancel_return', ?, ?, ?, ?, ?, ?, ?)`,
            [generateId("mov"), nowIso, item.product_id, item.product_name, qty, prevStock, nextStock, order.order_number, order.customer_name, actorName, `Restored upon cancelling all delivery batches for ${order.order_number}`]
          );
        }
      }
    }
  } else if (nonCancelled.every((b) => b.status === "Delivered")) {
    nextStatus = "Delivered";
    deliveredAt = new Date().toISOString();
  } else if (nonCancelled.some((b) => b.status === "Out for Delivery")) {
    nextStatus = "Out for Delivery";
  } else if (nonCancelled.some((b) => b.status === "Preparing")) {
    nextStatus = "Preparing";
  }

  const assignedList = Array.from(
    new Set(
      nonCancelled
        .map((b) => String(b.assigned_personnel || "").trim())
        .filter((n) => n && n.toLowerCase() !== "unassigned")
    )
  );
  const summaryAssigned = assignedList.length > 0 ? assignedList.join(", ") : null;

  await db.run(
    "UPDATE orders SET status = ?, delivered_at = COALESCE(?, delivered_at), assigned_personnel = ? WHERE id = ?",
    [nextStatus, deliveredAt, summaryAssigned, orderId]
  );
}

const binalbaganPlaceCache = new Map();

function isInsideBinalbaganPlace(item) {
  const lat = Number(item?.lat);
  const lng = Number(item?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (lat < 10.095 || lat > 10.255 || lng < 122.820 || lng > 123.110) return false;
  const addr = item?.address || {};
  const muni = String(addr.town || addr.municipality || addr.city || "").trim().toLowerCase();
  const display = String(item?.display_name || "").toLowerCase();
  if (muni) {
    return muni.includes("binalbagan");
  }
  return display.includes("binalbagan");
}

app.get("/api/places/search", requireAuth, asyncHandler(async (req, res) => {
  const q = String(req.query.q || "").trim();
  if (q.length < 2) {
    return res.json({ places: [] });
  }
  const cacheKey = q.toLowerCase();
  const cached = binalbaganPlaceCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return res.json({ places: cached.places });
  }

  try {
    const url =
      `https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&countrycodes=ph` +
      `&viewbox=122.820,10.255,123.110,10.095&bounded=1&limit=10` +
      `&q=${encodeURIComponent(`${q}, Binalbagan, Negros Occidental, Philippines`)}`;
    const resp = await fetch(url, {
      headers: {
        "User-Agent": "AquaFabzWaterStation/1.0",
        "Accept-Language": "en"
      },
      signal: AbortSignal.timeout(4500)
    });
    if (!resp.ok) {
      return res.json({ places: [] });
    }
    const raw = await resp.json().catch(() => []);
    if (!Array.isArray(raw)) {
      return res.json({ places: [] });
    }

    const places = raw
      .filter(isInsideBinalbaganPlace)
      .map((item) => {
        const addr = item.address || {};
        const parts = String(item.display_name || "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        const name = item.name || parts[0] || "Binalbagan Location";
        const brgyRaw = addr.village || addr.suburb || addr.quarter || addr.neighbourhood || "";
        const barangay = brgyRaw
          ? /^brgy\.?/i.test(brgyRaw)
            ? brgyRaw
            : `Brgy. ${brgyRaw}`
          : "";
        return {
          id: `osm-${item.place_id}`,
          name,
          barangay,
          address: parts.slice(0, 3).join(", "),
          displayName: item.display_name,
          category: item.type ? String(item.type).replace(/_/g, " ") : "Binalbagan",
          lat: Number(Number(item.lat).toFixed(6)),
          lng: Number(Number(item.lon).toFixed(6))
        };
      });

    binalbaganPlaceCache.set(cacheKey, {
      places,
      expiresAt: Date.now() + 10 * 60 * 1000
    });
    return res.json({ places });
  } catch {
    return res.json({ places: [] });
  }
}));

app.get("/api/station", asyncHandler(async (_req, res) => {
  res.json({
    station: await getStationInfo(),
    deliveryPersonnel: await getDeliveryPersonnelRoster(),
    drivers: await getDeliveryDrivers()
  });
}));

app.put("/api/station", requireAuth, requireAdmin, asyncHandler(async (req, res) => {
  const admin = req.user;
  const current = await getStationInfo();
  const stationName = String(req.body?.name ?? req.body?.station_name ?? current.name).trim();
  const address = String(req.body?.address ?? current.address).trim();
  const barangay = String(req.body?.barangay ?? current.barangay ?? STATION_INFO.barangay).trim();
  const city = String(req.body?.city ?? current.city ?? "Binalbagan").trim();
  const province = String(req.body?.province ?? current.province ?? "Negros Occidental").trim();
  const contactNumber = String(req.body?.contact ?? req.body?.contact_number ?? current.contact).trim();
  const lat = Number(req.body?.lat);
  const lng = Number(req.body?.lng);

  if (!stationName || !address) {
    return res.status(400).json({ error: "Station name and address are required." });
  }
  if (Number.isNaN(lat) || Number.isNaN(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return res.status(400).json({ error: "Valid latitude and longitude coordinates are required." });
  }

  const coordsJson = JSON.stringify({ lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) });
  const existingSetting = await db.get("SELECT id FROM settings WHERE id = 'set_station_main'");
  if (existingSetting) {
    await db.run(
      `UPDATE settings
       SET station_name = ?, address = ?, barangay = ?, city = ?, province = ?, contact_number = ?, coordinates_json = ?
       WHERE id = 'set_station_main'`,
      [stationName, address, barangay, city, province, contactNumber, coordsJson]
    );
  } else {
    await db.run(
      `INSERT INTO settings (
        id, station_name, tagline, branch_name, address, barangay, city, province,
        coordinates_json, contact_number, email, business_permit_no, doh_accreditation_no,
        currency_symbol, default_delivery_fee, default_container_deposit, tax_rate_percent,
        water_source_description
      ) VALUES ('set_station_main', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        stationName,
        STATION_INFO.tagline,
        STATION_INFO.branch_name,
        address,
        barangay,
        city,
        province,
        coordsJson,
        contactNumber,
        STATION_INFO.email,
        STATION_INFO.business_permit_no,
        STATION_INFO.doh_accreditation_no,
        STATION_INFO.currency_symbol,
        STATION_INFO.default_delivery_fee,
        STATION_INFO.default_container_deposit,
        STATION_INFO.tax_rate_percent,
        STATION_INFO.water_source_description
      ]
    );
  }

  await logActivity(
    admin.id,
    admin.username,
    admin.role,
    "STATION_UPDATE",
    `Updated station location to ${address} (${lat.toFixed(5)}, ${lng.toFixed(5)})`,
    "Settings"
  );
  res.json({ station: await getStationInfo() });
}));

app.get("/api/settings", requireAuth, asyncHandler(async (_req, res) => {
  const setting = await db.get("SELECT * FROM settings WHERE id = 'set_station_main'");
  res.json({ setting: setting || STATION_INFO });
}));

app.get("/api/compliance-logs", requireAuth, asyncHandler(async (_req, res) => {
  const logs = await db.all("SELECT * FROM compliance_logs ORDER BY date DESC, id DESC");
  res.json({ logs });
}));

app.post("/api/compliance-logs", requireAuth, requireStaff, asyncHandler(async (req, res) => {
  const { date, log_type, parameter_name, recorded_value, inspector_or_staff, status, notes } = req.body;
  if (!log_type || !parameter_name || !recorded_value) {
    res.status(400).json({ error: "Log type, parameter name, and recorded value are required." });
    return;
  }
  const id = generateId("cmp");
  const logDate = date || new Date().toISOString().slice(0, 10);
  await db.run(
    `INSERT INTO compliance_logs (id, date, log_type, parameter_name, recorded_value, inspector_or_staff, status, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      logDate,
      log_type,
      parameter_name,
      recorded_value,
      inspector_or_staff || req.user.name,
      status || "PASSED",
      notes || ""
    ]
  );
  await logActivity(req.user.id, req.user.username, req.user.role, "COMPLIANCE_LOG", `Recorded ${log_type}: ${parameter_name}`);
  const log = await db.get("SELECT * FROM compliance_logs WHERE id = ?", [id]);
  res.status(201).json({ log });
}));

async function getInactiveProductIds() {
  try {
    const row = await db.get("SELECT meta_value FROM app_meta WHERE meta_key = 'inactive_product_ids'");
    if (!row || !row.meta_value) return new Set();
    const arr = JSON.parse(row.meta_value);
    return Array.isArray(arr) ? new Set(arr.map(String)) : new Set();
  } catch {
    return new Set();
  }
}

async function setInactiveProductIds(idSet) {
  await db.upsertMeta("inactive_product_ids", JSON.stringify(Array.from(idSet)));
}

app.get("/api/public/overview", asyncHandler(async (_req, res) => {
  const inactiveIds = await getInactiveProductIds();
  const allProducts = await db.all(
    "SELECT id, code, name, category, unit, price, stock, min_stock, stock as stock_qty, min_stock as min_stock_level, is_water, description FROM products ORDER BY category ASC, name ASC"
  );
  const products = allProducts.filter((p) => !inactiveIds.has(p.id));

  const machines = await db.all(
    "SELECT id, code, name, location_name, barangay, coordinates_json, status, current_water_level_liters FROM vending_machines WHERE status != 'out_of_service' ORDER BY code ASC, id ASC"
  );

  const vendingMachines = machines.map((m) => {
    let lat = 10.1935;
    let lng = 122.8586;
    try {
      const parsed = JSON.parse(m.coordinates_json || "{}");
      lat = parsed.lat || lat;
      lng = parsed.lng || lng;
    } catch {}
    return { ...m, lat, lng };
  });

  const areaRows = await db.all(
    "SELECT DISTINCT barangay FROM customers WHERE TRIM(barangay) != '' ORDER BY barangay ASC"
  );

  res.json({
    station: await getStationInfo(),
    products,
    vendingMachines,
    serviceAreas: areaRows.map((r) => r.barangay)
  });
}));

app.get("/api/public/delivery-reference", asyncHandler(async (req, res) => {
  const personnel = String(req.query.personnel || "").trim();
  const status = String(req.query.status || "").trim();
  const deliveries = await buildDeliveryRecords({ personnel, status });

  res.json({
    station: await getStationInfo(),
    personnelRoster: await getDeliveryPersonnelRoster(),
    drivers: await getDeliveryDrivers(),
    deliveries
  });
}));

app.get("/api/public/delivery-reference/:token", asyncHandler(async (req, res) => {
  const token = String(req.params.token || "").trim();
  const allDeliveries = await buildDeliveryRecords();
  const match = allDeliveries.find(
    (d) =>
      String(d.id) === token ||
      String(d.share_token) === token ||
      String(d.order_no) === token ||
      String(d.delivery_no) === token
  );

  if (!match) {
    res.status(404).json({ error: "Delivery reference not found." });
    return;
  }

  res.json({
    station: await getStationInfo(),
    delivery: match
  });
}));

// -------------------------------------------------------------
// Auth & User Management Routes
// -------------------------------------------------------------
app.get("/api/auth/setup-status", asyncHandler(async (_req, res) => {
  const row = await db.get("SELECT COUNT(*) as cnt FROM users");
  res.json({ needsSetup: Number(row?.cnt || 0) === 0 });
}));

app.post("/api/auth/setup", asyncHandler(async (req, res) => {
  const existingCount = await db.get("SELECT COUNT(*) as cnt FROM users");
  if (Number(existingCount?.cnt || 0) > 0) {
    return res.status(403).json({ error: "An administrator account already exists. Please sign in." });
  }

  const name = String(req.body?.name || "").trim();
  const username = String(req.body?.username || "").trim();
  const password = String(req.body?.password || "");
  const email = String(req.body?.email || "").trim() || null;
  const phone = String(req.body?.phone || req.body?.contact_number || "").trim() || null;

  if (!name || !username || !password) {
    return res.status(400).json({ error: "Full name, username, and password are required." });
  }
  if (password.length < 6) {
    return res.status(400).json({ error: "Password must be at least 6 characters." });
  }

  const userId = generateId("usr");
  const token = crypto.randomBytes(32).toString("hex");
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + 1000 * 60 * 60 * 24 * 7).toISOString();

  await db.transaction(async () => {
    await db.run(
      `INSERT INTO users (id, customer_id, name, username, password_hash, role, email, phone, status, avatar, last_login)
       VALUES (?, NULL, ?, ?, ?, 'Administrator', ?, ?, 'active', NULL, ?)`,
      [userId, name, username, hashPassword(password), email, phone, nowIso]
    );
    await db.run(
      "INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
      [token, userId, nowIso, expiresAt]
    );
    await logActivity(userId, username, "Administrator", "ADMIN_SETUP", `Created initial Administrator account for ${name}`, "Authentication");
  });

  res.status(201).json({
    token,
    user: {
      id: userId,
      name,
      username,
      role: "Administrator",
      contact_number: phone || "",
      phone: phone || "",
      email: email || "",
      status: "active"
    }
  });
}));

app.post("/api/auth/login", asyncHandler(async (req, res) => {
  const username = String(req.body?.username || "").trim();
  const password = String(req.body?.password || "");
  if (!username || !password) {
    res.status(400).json({ error: "Please enter both username and password." });
    return;
  }
  const user = await db.get("SELECT * FROM users WHERE username = ?", [username]);
  if (!user) {
    res.status(401).json({ error: "Invalid username or password." });
    return;
  }
  if (user.role === "Driver") {
    res.status(403).json({
      error: "Driver profiles do not have login access. Use the Quick Delivery Sheet instead."
    });
    return;
  }
  if (user.status !== "active") {
    res.status(403).json({ error: "Your account has been deactivated. Please contact the Administrator." });
    return;
  }
  if (!verifyPassword(password, user.password_hash)) {
    await logActivity(user.id, user.username, user.role, "LOGIN_FAILED", "Failed login attempt", "Authentication");
    res.status(401).json({ error: "Invalid username or password." });
    return;
  }
  const token = crypto.randomBytes(32).toString("hex");
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 1000 * 60 * 60 * 24 * 7).toISOString();
  await db.run(
    "INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
    [token, user.id, now.toISOString(), expiresAt]
  );
  await db.run("UPDATE users SET last_login = ? WHERE id = ?", [now.toISOString(), user.id]);
  await logActivity(user.id, user.username, user.role, "LOGIN", `${user.role} ${user.name} logged in`, "Authentication");
  res.json({
    token,
    user: {
      id: user.id,
      name: user.name,
      username: user.username,
      role: user.role,
      contact_number: user.phone || "",
      phone: user.phone || "",
      email: user.email || "",
      availability: user.availability || "Available",
      vehicle_type: user.vehicle_type || DEFAULT_VEHICLE_TYPE,
      min_load_capacity: Number(user.min_load_capacity ?? DEFAULT_MIN_LOAD_CAPACITY),
      max_load_capacity: Number(user.max_load_capacity ?? DEFAULT_MAX_LOAD_CAPACITY),
      status: user.status
    }
  });
}));

app.post("/api/auth/logout", requireAuth, asyncHandler(async (req, res) => {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    const token = authHeader.slice(7).trim();
    await db.run("DELETE FROM sessions WHERE token = ?", [token]);
  }
  res.json({ ok: true });
}));

app.get("/api/auth/me", requireAuth, (req, res) => {
  res.json({ user: req.user });
});

app.put("/api/account/profile", requireAuth, asyncHandler(async (req, res) => {
  const user = req.user;
  const name = String(req.body?.name || "").trim();
  const contact_number = String(req.body?.contact_number || req.body?.phone || "").trim();
  const email = String(req.body?.email || "").trim();
  if (!name) {
    res.status(400).json({ error: "Name is required." });
    return;
  }
  await db.run("UPDATE users SET name = ?, phone = ?, email = ? WHERE id = ?", [name, contact_number, email, user.id]);
  await logActivity(user.id, user.username, user.role, "PROFILE_UPDATE", `Updated account details for ${name}`, "User");
  res.json({
    user: {
      ...user,
      name,
      contact_number,
      phone: contact_number,
      email
    }
  });
}));

app.put("/api/account/password", requireAuth, asyncHandler(async (req, res) => {
  const user = req.user;
  const currentPassword = String(req.body?.currentPassword || "");
  const newPassword = String(req.body?.newPassword || "");
  if (!currentPassword || !newPassword) {
    res.status(400).json({ error: "Both current and new passwords are required." });
    return;
  }
  if (newPassword.length < 6) {
    res.status(400).json({ error: "New password must be at least 6 characters." });
    return;
  }
  const row = await db.get("SELECT password_hash FROM users WHERE id = ?", [user.id]);
  if (!verifyPassword(currentPassword, row.password_hash)) {
    res.status(400).json({ error: "Current password is incorrect." });
    return;
  }
  await db.run("UPDATE users SET password_hash = ? WHERE id = ?", [hashPassword(newPassword), user.id]);
  await logActivity(user.id, user.username, user.role, "PASSWORD_CHANGE", `Changed account password for ${user.username}`, "Authentication");
  res.json({ ok: true, message: "Password updated successfully." });
}));

const passwordResetAttempts = new Map();
const PASSWORD_RESET_WINDOW_MS = 15 * 60 * 1000;
const PASSWORD_RESET_MAX_ATTEMPTS = 5;

function checkPasswordResetRateLimit(req) {
  const ip = String(req.ip || req.headers["x-forwarded-for"] || "unknown").split(",")[0].trim();
  const now = Date.now();
  const recent = (passwordResetAttempts.get(ip) || []).filter((ts) => now - ts < PASSWORD_RESET_WINDOW_MS);
  if (recent.length >= PASSWORD_RESET_MAX_ATTEMPTS) {
    const oldest = recent[0];
    const remainingSeconds = Math.max(1, Math.ceil((PASSWORD_RESET_WINDOW_MS - (now - oldest)) / 1000));
    return { blocked: true, remainingSeconds };
  }
  recent.push(now);
  passwordResetAttempts.set(ip, recent);
  return { blocked: false, remainingSeconds: 0 };
}

function constantTimeSecretMatch(provided, expected) {
  const providedDigest = crypto.createHash("sha256").update(String(provided || "")).digest();
  const expectedDigest = crypto.createHash("sha256").update(String(expected || "")).digest();
  return crypto.timingSafeEqual(providedDigest, expectedDigest);
}

app.post("/api/auth/forgot-password", asyncHandler(async (req, res) => {
  const rate = checkPasswordResetRateLimit(req);
  if (rate.blocked) {
    return res.status(429).json({
      remainingSeconds: rate.remainingSeconds,
      error: `Too many reset attempts. Please try again in ${rate.remainingSeconds} seconds.`
    });
  }

  const username = String(req.body?.username || "").trim();
  const note = String(req.body?.note || "").trim().slice(0, 250);
  if (!username) {
    return res.status(400).json({ error: "Please enter your username." });
  }

  const user = await db.get(
    "SELECT id, name, username, role, status FROM users WHERE LOWER(username) = LOWER(?)",
    [username]
  );

  if (user && user.status === "active" && user.role !== "Driver") {
    const nowIso = new Date().toISOString();
    const existingPending = await db.get(
      "SELECT id FROM password_reset_requests WHERE user_id = ? AND status = 'Pending' LIMIT 1",
      [user.id]
    );
    if (existingPending) {
      await db.run(
        "UPDATE password_reset_requests SET note = COALESCE(NULLIF(?, ''), note), created_at = ? WHERE id = ?",
        [note, nowIso, existingPending.id]
      );
    } else {
      await db.run(
        `INSERT INTO password_reset_requests (id, user_id, username, requester_name, note, status, resolved_by, resolved_at, created_at)
         VALUES (?, ?, ?, ?, ?, 'Pending', NULL, NULL, ?)`,
        [generateId("pwr"), user.id, user.username, user.name, note || null, nowIso]
      );
    }
    await logActivity(
      user.id,
      user.username,
      user.role,
      "PASSWORD_RESET_REQUEST",
      `Requested password reset for ${user.username}`,
      "Authentication"
    );
  }

  res.json({
    ok: true,
    message:
      "If an active account matches that username, a password reset request has been sent to the Administrator."
  });
}));

app.post("/api/auth/reset-password-with-key", asyncHandler(async (req, res) => {
  const rate = checkPasswordResetRateLimit(req);
  if (rate.blocked) {
    return res.status(429).json({
      remainingSeconds: rate.remainingSeconds,
      error: `Too many reset attempts. Please try again in ${rate.remainingSeconds} seconds.`
    });
  }

  const configuredRecoveryKey = String(process.env.ADMIN_RECOVERY_KEY || "").trim();
  if (!configuredRecoveryKey) {
    return res.status(503).json({
      error:
        "Recovery key is not configured on this server. Set ADMIN_RECOVERY_KEY in environment settings or ask an Administrator to approve your reset request."
    });
  }

  const username = String(req.body?.username || "").trim();
  const recoveryKey = String(req.body?.recoveryKey || "").trim();
  const newPassword = String(req.body?.newPassword || "");

  if (!username || !recoveryKey || !newPassword) {
    return res.status(400).json({ error: "Username, recovery key, and new password are required." });
  }
  if (newPassword.length < 6) {
    return res.status(400).json({ error: "New password must be at least 6 characters." });
  }

  const user = await db.get(
    "SELECT id, name, username, role, status FROM users WHERE LOWER(username) = LOWER(?)",
    [username]
  );

  const keyValid = constantTimeSecretMatch(recoveryKey, configuredRecoveryKey);
  if (!keyValid || !user || user.status !== "active" || user.role === "Driver") {
    return res.status(401).json({ error: "Invalid username or recovery key." });
  }

  const nowIso = new Date().toISOString();
  await db.transaction(async () => {
    await db.run("UPDATE users SET password_hash = ? WHERE id = ?", [hashPassword(newPassword), user.id]);
    await db.run("DELETE FROM sessions WHERE user_id = ?", [user.id]);
    await db.run(
      "UPDATE password_reset_requests SET status = 'Approved', resolved_by = 'Recovery Key', resolved_at = ? WHERE user_id = ? AND status = 'Pending'",
      [nowIso, user.id]
    );
    await logActivity(
      user.id,
      user.username,
      user.role,
      "PASSWORD_RESET",
      `Password reset via server recovery key for ${user.username}`,
      "Authentication"
    );
  });

  res.json({ ok: true, message: "Password has been reset. You can now log in with your new password." });
}));

app.get("/api/staff", requireAuth, requireAdmin, asyncHandler(async (_req, res) => {
  const rows = await db.all(
    `SELECT id, name, username, role, phone as contact_number, phone, email,
            COALESCE(NULLIF(TRIM(availability), ''), 'Available') as availability,
            COALESCE(NULLIF(TRIM(vehicle_type), ''), 'Tricycle') as vehicle_type,
            COALESCE(min_load_capacity, 1) as min_load_capacity,
            COALESCE(max_load_capacity, 10) as max_load_capacity,
            status, last_login as created_at
       FROM users
      ORDER BY role ASC, name ASC`
  );
  res.json({ accounts: rows });
}));

app.get("/api/staff/reset-requests", requireAuth, requireAdmin, asyncHandler(async (_req, res) => {
  const requests = await db.all(
    `SELECT r.id, r.user_id, r.username, r.requester_name, r.note, r.status,
            r.resolved_by, r.resolved_at, r.created_at, u.role
       FROM password_reset_requests r
       LEFT JOIN users u ON u.id = r.user_id
      ORDER BY CASE WHEN r.status = 'Pending' THEN 0 ELSE 1 END, r.created_at DESC
      LIMIT 30`
  );
  res.json({ requests });
}));

app.post("/api/staff/reset-requests/:id/resolve", requireAuth, requireAdmin, asyncHandler(async (req, res) => {
  const admin = req.user;
  const id = String(req.params.id || "").trim();
  const action = String(req.body?.action || "").trim().toLowerCase();
  const newPassword = String(req.body?.new_password || "");

  const reqRow = await db.get("SELECT * FROM password_reset_requests WHERE id = ?", [id]);
  if (!reqRow) {
    return res.status(404).json({ error: "Password reset request not found." });
  }
  if (reqRow.status !== "Pending") {
    return res.status(400).json({ error: "This reset request has already been resolved." });
  }

  const nowIso = new Date().toISOString();
  if (action === "dismiss") {
    await db.run(
      "UPDATE password_reset_requests SET status = 'Dismissed', resolved_by = ?, resolved_at = ? WHERE id = ?",
      [admin.name, nowIso, id]
    );
    await logActivity(
      admin.id,
      admin.username,
      admin.role,
      "PASSWORD_RESET_DISMISSED",
      `Dismissed password reset request for ${reqRow.username}`,
      "Authentication"
    );
    return res.json({ ok: true });
  }

  if (action !== "approve") {
    return res.status(400).json({ error: "Action must be approve or dismiss." });
  }
  if (newPassword.length < 6) {
    return res.status(400).json({ error: "Temporary password must be at least 6 characters." });
  }

  await db.transaction(async () => {
    await db.run("UPDATE users SET password_hash = ? WHERE id = ?", [hashPassword(newPassword), reqRow.user_id]);
    await db.run("DELETE FROM sessions WHERE user_id = ?", [reqRow.user_id]);
    await db.run(
      "UPDATE password_reset_requests SET status = 'Approved', resolved_by = ?, resolved_at = ? WHERE id = ?",
      [admin.name, nowIso, id]
    );
    await logActivity(
      admin.id,
      admin.username,
      admin.role,
      "PASSWORD_RESET_APPROVED",
      `Reset password for ${reqRow.username} per reset request`,
      "Authentication"
    );
  });

  res.json({ ok: true, message: `Password reset for ${reqRow.username}.` });
}));

app.post("/api/staff", requireAuth, requireAdmin, asyncHandler(async (req, res) => {
  const admin = req.user;
  const name = String(req.body?.name || "").trim();
  const role = String(req.body?.role || "Staff").trim();
  const contact_number = String(req.body?.contact_number || req.body?.phone || "").trim();
  const email = String(req.body?.email || "").trim();
  const requestedAvailability = req.body?.availability ? String(req.body.availability).trim() : "Available";
  if (!MANAGEABLE_ROLES.has(role)) {
    res.status(400).json({ error: "Role must be Staff or Driver." });
    return;
  }
  if (!name) {
    res.status(400).json({ error: "Name is required." });
    return;
  }
  if (req.body?.availability && !VALID_DRIVER_AVAILABILITY.has(requestedAvailability)) {
    res.status(400).json({ error: "Availability must be Available, On Delivery, On Break, or Off Duty." });
    return;
  }

  let finalUsername = "";
  let passwordHash = "";
  if (role === "Driver") {
    finalUsername = `drv_${crypto.randomBytes(6).toString("hex")}`;
    passwordHash = hashPassword(crypto.randomBytes(32).toString("hex"));
  } else {
    const username = String(req.body?.username || "").trim();
    const password = String(req.body?.password || "");
    if (!username || !password) {
      res.status(400).json({ error: "Name, username, and temporary password are required." });
      return;
    }
    if (password.length < 6) {
      res.status(400).json({ error: "Temporary password must be at least 6 characters." });
      return;
    }
    const existing = await db.get("SELECT id FROM users WHERE LOWER(username) = LOWER(?)", [username]);
    if (existing) {
      res.status(409).json({ error: `Username "${username}" is already in use.` });
      return;
    }
    finalUsername = username;
    passwordHash = hashPassword(password);
  }

  const capacityParsed =
    role === "Driver"
      ? parseCapacityPayload(req.body)
      : { vehicleType: DEFAULT_VEHICLE_TYPE, minLoad: DEFAULT_MIN_LOAD_CAPACITY, maxLoad: DEFAULT_MAX_LOAD_CAPACITY };
  if (capacityParsed.error) {
    res.status(400).json({ error: capacityParsed.error });
    return;
  }

  const availability = role === "Driver" ? requestedAvailability : "Available";
  const id = generateId("usr");
  const now = new Date().toISOString();
  await db.run(
    `INSERT INTO users (id, customer_id, name, username, password_hash, role, email, phone, availability, vehicle_type, min_load_capacity, max_load_capacity, status, avatar, last_login)
     VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', NULL, ?)`,
    [
      id,
      name,
      finalUsername,
      passwordHash,
      role,
      email,
      contact_number,
      availability,
      capacityParsed.vehicleType,
      capacityParsed.minLoad,
      capacityParsed.maxLoad,
      now
    ]
  );
  await logActivity(
    admin.id,
    admin.username,
    admin.role,
    role === "Driver" ? "DRIVER_CREATE" : "STAFF_CREATE",
    role === "Driver"
      ? `Created Driver profile for ${name}`
      : `Created Staff account for ${name} (${finalUsername})`,
    "User"
  );
  const created = await db.get(
    `SELECT id, name, username, role, phone as contact_number,
            COALESCE(NULLIF(TRIM(availability), ''), 'Available') as availability,
            COALESCE(NULLIF(TRIM(vehicle_type), ''), 'Tricycle') as vehicle_type,
            COALESCE(min_load_capacity, 1) as min_load_capacity,
            COALESCE(max_load_capacity, 10) as max_load_capacity,
            status, last_login as created_at
       FROM users WHERE id = ?`,
    [id]
  );
  res.status(201).json({ account: created });
}));

app.put("/api/staff/:id", requireAuth, requireAdmin, asyncHandler(async (req, res) => {
  const admin = req.user;
  const id = String(req.params.id);
  const target = await db.get("SELECT * FROM users WHERE id = ?", [id]);
  if (!target) {
    res.status(404).json({ error: "Account not found." });
    return;
  }
  if (!MANAGEABLE_ROLES.has(target.role)) {
    res.status(400).json({ error: "Only Staff and Driver accounts can be modified here." });
    return;
  }
  const name = String(req.body?.name || target.name).trim();
  const nextRole = req.body?.role ? String(req.body.role).trim() : target.role;
  const contact_number = String(req.body?.contact_number ?? target.phone ?? "").trim();
  const newPassword = req.body?.password ? String(req.body.password) : "";
  const hasAvailability = req.body?.availability !== undefined;
  const nextAvailability = hasAvailability
    ? String(req.body.availability).trim()
    : target.availability || "Available";
  if (!name) {
    res.status(400).json({ error: "Account name cannot be empty." });
    return;
  }
  if (!MANAGEABLE_ROLES.has(nextRole)) {
    res.status(400).json({ error: "Role must be Staff or Driver." });
    return;
  }
  if (hasAvailability && !VALID_DRIVER_AVAILABILITY.has(nextAvailability)) {
    res.status(400).json({ error: "Availability must be Available, On Delivery, On Break, or Off Duty." });
    return;
  }
  const capacityParsed =
    nextRole === "Driver"
      ? parseCapacityPayload(req.body, target)
      : {
          vehicleType: target.vehicle_type || DEFAULT_VEHICLE_TYPE,
          minLoad: Number(target.min_load_capacity ?? DEFAULT_MIN_LOAD_CAPACITY),
          maxLoad: Number(target.max_load_capacity ?? DEFAULT_MAX_LOAD_CAPACITY)
        };
  if (capacityParsed.error) {
    res.status(400).json({ error: capacityParsed.error });
    return;
  }

  let nextUsername = target.username;
  if (nextRole === "Staff" && target.role === "Driver" && String(target.username || "").startsWith("drv_")) {
    const requestedUsername = String(req.body?.username || "").trim();
    if (!requestedUsername) {
      res.status(400).json({ error: "Username is required when changing a Driver to Staff." });
      return;
    }
    const existing = await db.get("SELECT id FROM users WHERE LOWER(username) = LOWER(?) AND id != ?", [requestedUsername, id]);
    if (existing) {
      res.status(409).json({ error: `Username "${requestedUsername}" is already in use.` });
      return;
    }
    if (!newPassword || newPassword.length < 6) {
      res.status(400).json({ error: "A password of at least 6 characters is required when changing a Driver to Staff." });
      return;
    }
    nextUsername = requestedUsername;
  }

  await db.run(
    "UPDATE users SET name = ?, username = ?, phone = ?, role = ?, availability = ?, vehicle_type = ?, min_load_capacity = ?, max_load_capacity = ? WHERE id = ?",
    [
      name,
      nextUsername,
      contact_number,
      nextRole,
      nextRole === "Driver" ? nextAvailability : "Available",
      capacityParsed.vehicleType,
      capacityParsed.minLoad,
      capacityParsed.maxLoad,
      id
    ]
  );
  if (nextRole === "Driver") {
    await db.run("DELETE FROM sessions WHERE user_id = ?", [id]);
  } else if (newPassword) {
    if (newPassword.length < 6) {
      res.status(400).json({ error: "Password must be at least 6 characters." });
      return;
    }
    await db.run("UPDATE users SET password_hash = ? WHERE id = ?", [hashPassword(newPassword), id]);
  }
  await logActivity(
    admin.id,
    admin.username,
    admin.role,
    nextRole === "Driver" ? "DRIVER_UPDATE" : "STAFF_UPDATE",
    nextRole === "Driver"
      ? `Updated Driver profile for ${name}`
      : `Updated Staff account ${nextUsername} (${name})`,
    "User"
  );
  const updated = await db.get(
    `SELECT id, name, username, role, phone as contact_number,
            COALESCE(NULLIF(TRIM(availability), ''), 'Available') as availability,
            COALESCE(NULLIF(TRIM(vehicle_type), ''), 'Tricycle') as vehicle_type,
            COALESCE(min_load_capacity, 1) as min_load_capacity,
            COALESCE(max_load_capacity, 10) as max_load_capacity,
            status
       FROM users WHERE id = ?`,
    [id]
  );
  res.json({ account: updated });
}));

app.patch("/api/staff/:id/status", requireAuth, requireAdmin, asyncHandler(async (req, res) => {
  const admin = req.user;
  const id = String(req.params.id);
  const status = req.body?.status === "inactive" ? "inactive" : "active";
  const target = await db.get("SELECT * FROM users WHERE id = ?", [id]);
  if (!target) {
    res.status(404).json({ error: "Account not found." });
    return;
  }
  if (!MANAGEABLE_ROLES.has(target.role)) {
    res.status(400).json({ error: "Cannot deactivate Administrator account." });
    return;
  }
  await db.run("UPDATE users SET status = ? WHERE id = ?", [status, id]);
  if (status === "inactive") {
    await db.run("DELETE FROM sessions WHERE user_id = ?", [id]);
  }
  await logActivity(
    admin.id,
    admin.username,
    admin.role,
    target.role === "Driver" ? "DRIVER_STATUS" : "STAFF_DEACTIVATE",
    `${status === "inactive" ? "Deactivated" : "Reactivated"} ${target.role} account ${target.username}`,
    "User"
  );
  res.json({ ok: true, status });
}));

// -------------------------------------------------------------
// Products & Inventory Routes
// -------------------------------------------------------------
app.get("/api/products", requireAuth, asyncHandler(async (_req, res) => {
  const inactiveIds = await getInactiveProductIds();
  const rows = await db.all("SELECT *, stock as stock_qty, min_stock as min_stock_level, is_water as is_container_water FROM products ORDER BY category ASC, name ASC");
  const products = rows.map((p) => ({
    ...p,
    stock_qty: p.stock,
    min_stock_level: p.min_stock,
    is_container: p.category === "Water Container" ? 1 : 0,
    status: inactiveIds.has(p.id) ? "inactive" : "active"
  }));
  const machines = await db.all("SELECT *, current_water_level_liters as stock_qty, 50 as min_stock_level FROM vending_machines WHERE status != 'out_of_service' ORDER BY code ASC, id ASC");
  const vendingMachines = machines.map((m) => {
    let lat = 10.1935;
    let lng = 122.8586;
    try {
      const parsed = JSON.parse(m.coordinates_json || "{}");
      lat = parsed.lat || lat;
      lng = parsed.lng || lng;
    } catch {}
    return { ...m, lat, lng, stock_qty: m.current_water_level_liters, min_stock_level: 50 };
  });
  res.json({ products, vendingMachines });
}));

app.post("/api/products", requireAuth, requireAdmin, asyncHandler(async (req, res) => {
  const admin = req.user;
  const name = String(req.body?.name || "").trim();
  const category = String(req.body?.category || "").trim();
  const unit = String(req.body?.unit || "").trim();
  const price = Number(req.body?.price);
  const cost = Number(req.body?.cost ?? 0);
  const stock = Number(req.body?.stock_qty ?? req.body?.stock ?? 0);
  const min_stock = Number(req.body?.min_stock_level ?? req.body?.min_stock ?? 10);
  const is_water = req.body?.is_water ? 1 : (category === "Purified Water" || category === "Mineral Water") ? 1 : 0;
  const description = String(req.body?.description || name).trim();
  const requires_container_swap = req.body?.requires_container_swap ? 1 : 0;

  if (!name || !category || !unit || Number.isNaN(price) || price <= 0) {
    res.status(400).json({ error: "Product name, category, unit, and valid price are required." });
    return;
  }
  const dup = await db.get("SELECT id FROM products WHERE LOWER(name) = LOWER(?)", [name]);
  if (dup) {
    res.status(409).json({ error: `Product "${name}" already exists.` });
    return;
  }
  const id = generateId("prd");
  const code = await nextCode("PRD", "products", "code");
  await db.run(
    `INSERT INTO products (id, code, name, category, price, cost, stock, min_stock, unit, is_water, description, requires_container_swap)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, code, name, category, price, cost, stock, min_stock, unit, is_water, description, requires_container_swap]
  );

  await logActivity(admin.id, admin.username, admin.role, "PRODUCT_CREATE", `Added product "${name}" (₱${price.toFixed(2)})`, "Inventory");
  const product = await db.get("SELECT *, stock as stock_qty, min_stock as min_stock_level FROM products WHERE id = ?", [id]);
  res.status(201).json({ product: { ...product, stock_qty: product.stock, min_stock_level: product.min_stock } });
}));

app.put("/api/products/:id", requireAuth, requireAdmin, asyncHandler(async (req, res) => {
  const admin = req.user;
  const id = String(req.params.id);
  const existing = await db.get("SELECT * FROM products WHERE id = ?", [id]);
  if (!existing) {
    res.status(404).json({ error: "Product not found." });
    return;
  }
  const name = String(req.body?.name || existing.name).trim();
  const category = String(req.body?.category || existing.category).trim();
  const unit = String(req.body?.unit || existing.unit).trim();
  const price = Number(req.body?.price ?? existing.price);
  const cost = Number(req.body?.cost ?? existing.cost);
  const min_stock = Number(req.body?.min_stock_level ?? req.body?.min_stock ?? existing.min_stock);
  const description = String(req.body?.description ?? existing.description).trim();

  await db.run(
    `UPDATE products SET name = ?, category = ?, unit = ?, price = ?, cost = ?, min_stock = ?, description = ?
     WHERE id = ?`,
    [name, category, unit, price, cost, min_stock, description, id]
  );

  if (Number(existing.price) !== price) {
    await logActivity(admin.id, admin.username, admin.role, "PRICE_CHANGE", `Changed price of "${name}" from ₱${Number(existing.price).toFixed(2)} to ₱${price.toFixed(2)}`, "Inventory");
  }
  const product = await db.get("SELECT *, stock as stock_qty, min_stock as min_stock_level FROM products WHERE id = ?", [id]);
  const inactiveIds = await getInactiveProductIds();
  res.json({
    product: {
      ...product,
      stock_qty: product.stock,
      min_stock_level: product.min_stock,
      status: inactiveIds.has(product.id) ? "inactive" : "active"
    }
  });
}));

app.patch("/api/products/:id/status", requireAuth, requireAdmin, asyncHandler(async (req, res) => {
  const admin = req.user;
  const id = String(req.params.id);
  const nextStatus = req.body?.status === "inactive" ? "inactive" : "active";
  const existing = await db.get("SELECT * FROM products WHERE id = ?", [id]);
  if (!existing) {
    res.status(404).json({ error: "Product not found." });
    return;
  }
  const inactiveIds = await getInactiveProductIds();
  if (nextStatus === "inactive") {
    inactiveIds.add(id);
  } else {
    inactiveIds.delete(id);
  }
  await setInactiveProductIds(inactiveIds);
  await logActivity(admin.id, admin.username, admin.role, "PRODUCT_STATUS", `Marked product "${existing.name}" as ${nextStatus}`, "Inventory");
  res.json({ ok: true, status: nextStatus });
}));

app.get("/api/stock-movements", requireAuth, asyncHandler(async (_req, res) => {
  const movements = await db.all(`
    SELECT sm.*,
      p.name as product_name,
      sm.date as movement_date,
      sm.date as created_at,
      sm.quantity as quantity_change,
      sm.new_stock as new_qty,
      sm.notes as reason,
      vm.name as vending_machine_name
    FROM stock_movements sm
    LEFT JOIN products p ON p.id = sm.product_id
    LEFT JOIN vending_machines vm ON vm.id = sm.supplier_or_party
    ORDER BY sm.date DESC, sm.id DESC LIMIT 150
  `);
  res.json({ movements });
}));

app.post("/api/inventory/move", requireAuth, requireStaff, asyncHandler(async (req, res) => {
  const staff = req.user;
  const product_id = String(req.body?.product_id);
  const movement_type = String(req.body?.movement_type || "");
  const quantity = Number(req.body?.quantity);
  const vending_machine_id = req.body?.vending_machine_id ? String(req.body.vending_machine_id) : null;
  const reason = String(req.body?.reason || "").trim();

  const product = await db.get("SELECT * FROM products WHERE id = ?", [product_id]);
  if (!product) {
    res.status(404).json({ error: "Product not found." });
    return;
  }
  if (!["stock_in", "stock_out", "adjustment", "vending_restock"].includes(movement_type)) {
    res.status(400).json({ error: "Invalid stock movement type." });
    return;
  }
  let newQty = product.stock;
  let qtyChange = 0;
  if (movement_type === "stock_in") {
    if (quantity <= 0) return res.status(400).json({ error: "Quantity must be > 0." });
    qtyChange = quantity;
    newQty = product.stock + quantity;
  } else if (movement_type === "stock_out" || movement_type === "vending_restock") {
    if (quantity <= 0 || quantity > product.stock) {
      return res.status(400).json({ error: `Cannot deduct ${quantity}; stock is ${product.stock}.` });
    }
    qtyChange = -quantity;
    newQty = product.stock - quantity;
  } else if (movement_type === "adjustment") {
    newQty = quantity;
    qtyChange = newQty - product.stock;
  }

  if (movement_type === "vending_restock") {
    if (!vending_machine_id) return res.status(400).json({ error: "Select a vending machine to restock." });
    const vm = await db.get("SELECT * FROM vending_machines WHERE id = ?", [vending_machine_id]);
    if (!vm) return res.status(404).json({ error: "Vending machine not found." });
    if (vm.status === "out_of_service") {
      return res.status(400).json({ error: "This vending machine is Out of Service and cannot be restocked." });
    }
  }

  const movId = generateId("mov");
  await db.transaction(async () => {
    await db.run("UPDATE products SET stock = ? WHERE id = ?", [newQty, product.id]);
    if (movement_type === "vending_restock" && vending_machine_id) {
      await db.run(
        "UPDATE vending_machines SET current_water_level_liters = current_water_level_liters + ?, last_serviced = ? WHERE id = ?",
        [quantity * 19, new Date().toISOString().slice(0, 10), vending_machine_id]
      );
    }
    await db.run(
      `INSERT INTO stock_movements (id, date, product_id, product_name, movement_type, quantity, previous_stock, new_stock, reference_no, supplier_or_party, staff_name, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        movId,
        new Date().toISOString(),
        product.id,
        product.name,
        movement_type,
        qtyChange,
        product.stock,
        newQty,
        `MOV-${Date.now()}`,
        vending_machine_id || "Main Station",
        staff.name,
        reason || "Stock adjustment"
      ]
    );
    await logActivity(staff.id, staff.username, staff.role, "STOCK_ADJUSTMENT", `Updated stock for "${product.name}" from ${product.stock} to ${newQty}`, "Inventory");
  });

  const updatedProduct = await db.get("SELECT *, stock as stock_qty, min_stock as min_stock_level FROM products WHERE id = ?", [product.id]);
  res.json({ ok: true, product: { ...updatedProduct, stock_qty: updatedProduct.stock, min_stock_level: updatedProduct.min_stock } });
}));

// -------------------------------------------------------------
// Customers & Location Mapping Routes (ERD JSON fields)
// -------------------------------------------------------------
function extractLocations(customer) {
  const locs = [];
  let primaryCoords = null;
  if (customer.coordinates_json) {
    try {
      const parsed = JSON.parse(customer.coordinates_json);
      if (parsed.lat !== undefined && parsed.lng !== undefined && !Number.isNaN(Number(parsed.lat))) {
        primaryCoords = { lat: Number(parsed.lat), lng: Number(parsed.lng) };
      }
    } catch {}
  }

  if (primaryCoords) {
    locs.push({
      id: `loc_${customer.id}_primary`,
      label: "Primary Residence",
      address: customer.primary_address,
      barangay: customer.barangay || "Brgy. Poblacion",
      landmark_notes: customer.delivery_notes || "",
      lat: primaryCoords.lat,
      lng: primaryCoords.lng,
      is_primary: 1
    });
  }

  if (customer.additional_locations_json) {
    try {
      const extra = JSON.parse(customer.additional_locations_json);
      if (Array.isArray(extra)) {
        extra.forEach((e, idx) => {
          if (e.lat !== undefined && e.lng !== undefined && !Number.isNaN(Number(e.lat))) {
            locs.push({
              id: e.id || `loc_${customer.id}_extra_${idx}`,
              label: e.label || `Location ${idx + 2}`,
              address: e.address || customer.primary_address,
              barangay: e.barangay || customer.barangay,
              landmark_notes: e.landmark_notes || "",
              lat: Number(e.lat),
              lng: Number(e.lng),
              is_primary: 0
            });
          }
        });
      }
    } catch {}
  }
  return locs;
}

app.get("/api/customers", requireAuth, asyncHandler(async (req, res) => {
  const search = String(req.query.q || "").trim().toLowerCase();
  const type = String(req.query.type || "").trim();
  const containerStatus = String(req.query.containerStatus || "").trim();

  let sql = "SELECT * FROM customers WHERE 1=1";
  const params = [];
  if (type && type !== "all") {
    sql += " AND customer_type = ?";
    params.push(type);
  }
  if (search) {
    sql += " AND (LOWER(name) LIKE ? OR LOWER(contact_number) LIKE ? OR LOWER(primary_address) LIKE ?)";
    const like = `%${search}%`;
    params.push(like, like, like);
  }
  sql += " ORDER BY registered_date DESC, id DESC";

  const rows = await db.all(sql, params);
  const enriched = await Promise.all(
    rows.map(async (c) => {
      const locations = extractLocations(c);
      const openOrdersRow = await db.get("SELECT COUNT(*) as cnt FROM orders WHERE customer_id = ? AND status NOT IN ('Delivered', 'Completed', 'Cancelled')", [c.id]);
      const containersRow = await db.get("SELECT COALESCE(SUM(quantity), 0) as cnt FROM containers WHERE customer_id = ? AND action_type = 'borrowed' AND status = 'Open'", [c.id]);
      return {
        ...c,
        address: c.primary_address,
        locations,
        open_orders_count: Number(openOrdersRow?.cnt || 0),
        unreturned_containers: Number(containersRow?.cnt || 0) || c.containers_held || 0
      };
    })
  );

  const filtered = containerStatus === "borrowed"
    ? enriched.filter((c) => c.unreturned_containers > 0)
    : containerStatus === "not_borrowed"
      ? enriched.filter((c) => c.unreturned_containers === 0)
      : enriched;

  res.json({ customers: filtered });
}));

app.post("/api/customers", requireAuth, requireStaff, asyncHandler(async (req, res) => {
  const name = String(req.body?.name || "").trim();
  const contact_number = String(req.body?.contact_number || "").trim();
  const address = String(req.body?.address || req.body?.primary_address || "").trim();
  const customer_type = String(req.body?.customer_type || "regular");
  const forceCreate = Boolean(req.body?.forceCreate);

  if (!name || !contact_number || !address) {
    res.status(400).json({ error: "Name, contact number, and address are required." });
    return;
  }
  if (!forceCreate) {
    const similar = await db.get(
      "SELECT id, name, contact_number FROM customers WHERE LOWER(name) = LOWER(?) OR contact_number = ?",
      [name, contact_number]
    );
    if (similar) {
      res.status(409).json({
        error: `A similar customer profile already exists: ${similar.name} (${similar.contact_number}).`,
        existingCustomer: similar
      });
      return;
    }
  }

  const id = generateId("cust");
  const today = new Date().toISOString().slice(0, 10);
  let coords = null;
  let additionalLocs = [];

  if (Array.isArray(req.body?.locations) && req.body.locations.length > 0) {
    const primary = req.body.locations[0];
    if (primary.lat !== undefined && primary.lng !== undefined && !Number.isNaN(Number(primary.lat))) {
      coords = { lat: Number(primary.lat), lng: Number(primary.lng) };
    }
    additionalLocs = req.body.locations.slice(1);
  } else if (req.body?.lat !== undefined && req.body?.lng !== undefined && !Number.isNaN(Number(req.body.lat))) {
    coords = { lat: Number(req.body.lat), lng: Number(req.body.lng) };
  }

  await db.run(
    `INSERT INTO customers (
      id, name, contact_number, email, customer_type, primary_address, barangay, city,
      coordinates_json, delivery_notes, containers_held, total_orders, total_spent,
      registered_date, status, additional_locations_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0.00, ?, 'active', ?)`,
    [
      id,
      name,
      contact_number,
      req.body?.email || null,
      customer_type,
      address,
      req.body?.barangay || "Brgy. Poblacion",
      "Binalbagan",
      coords ? JSON.stringify(coords) : null,
      req.body?.notes || req.body?.delivery_notes || "",
      today,
      JSON.stringify(additionalLocs)
    ]
  );

  await logActivity(req.user.id, req.user.username, req.user.role, "CUSTOMER_CREATE", `Registered customer ${name}`, "Customer");
  const customer = await db.get("SELECT * FROM customers WHERE id = ?", [id]);
  res.status(201).json({ customer: { ...customer, address: customer.primary_address, locations: extractLocations(customer) } });
}));

app.put("/api/customers/:id", requireAuth, requireStaff, asyncHandler(async (req, res) => {
  const id = String(req.params.id);
  const target = await db.get("SELECT * FROM customers WHERE id = ?", [id]);
  if (!target) {
    res.status(404).json({ error: "Customer not found." });
    return;
  }
  const name = String(req.body?.name || target.name).trim();
  const contact_number = String(req.body?.contact_number || target.contact_number).trim();
  const email = req.body?.email !== undefined ? (String(req.body.email || "").trim() || null) : target.email;
  const address = String(req.body?.address || req.body?.primary_address || target.primary_address).trim();
  const customer_type = String(req.body?.customer_type || target.customer_type);

  await db.run(
    `UPDATE customers SET name = ?, contact_number = ?, email = ?, primary_address = ?, customer_type = ?
     WHERE id = ?`,
    [name, contact_number, email, address, customer_type, id]
  );

  await logActivity(req.user.id, req.user.username, req.user.role, "CUSTOMER_UPDATE", `Updated customer ${name}`, "Customer");
  const updated = await db.get("SELECT * FROM customers WHERE id = ?", [id]);
  res.json({ customer: { ...updated, address: updated.primary_address, locations: extractLocations(updated) } });
}));

app.delete("/api/customers/:id", requireAuth, requireStaff, asyncHandler(async (req, res) => {
  const id = String(req.params.id || "").trim();
  const target = await db.get("SELECT * FROM customers WHERE id = ?", [id]);
  if (!target) {
    res.status(404).json({ error: "Customer not found." });
    return;
  }

  await db.transaction(async () => {
    await db.run("UPDATE orders SET customer_id = NULL WHERE customer_id = ?", [id]);
    await db.run("UPDATE sales SET customer_id = NULL WHERE customer_id = ?", [id]);
    await db.run("UPDATE containers SET customer_id = NULL WHERE customer_id = ?", [id]);
    await db.run("DELETE FROM customers WHERE id = ?", [id]);
    await logActivity(
      req.user.id,
      req.user.username,
      req.user.role,
      "CUSTOMER_DELETE",
      `Deleted customer profile ${target.name} (${target.contact_number})`,
      "Customer"
    );
  });

  res.json({ ok: true, id });
}));

app.post("/api/customers/:id/locations", requireAuth, requireStaff, asyncHandler(async (req, res) => {
  const cid = String(req.params.id);
  const customer = await db.get("SELECT * FROM customers WHERE id = ?", [cid]);
  if (!customer) {
    res.status(404).json({ error: "Customer not found." });
    return;
  }
  const label = String(req.body?.label || "Branch Location").trim();
  const address = String(req.body?.address || customer.primary_address).trim();
  const barangay = String(req.body?.barangay || customer.barangay).trim();
  const landmark_notes = String(req.body?.landmark_notes || "").trim();
  const lat = Number(req.body?.lat || 10.1935);
  const lng = Number(req.body?.lng || 122.8586);
  const is_primary = Boolean(req.body?.is_primary);

  const newLoc = {
    id: `loc_${cid}_${Date.now()}`,
    label,
    address,
    barangay,
    landmark_notes,
    lat,
    lng,
    is_primary: is_primary ? 1 : 0
  };

  if (is_primary) {
    await db.run(
      `UPDATE customers SET primary_address = ?, barangay = ?, coordinates_json = ?, delivery_notes = ?
       WHERE id = ?`,
      [address, barangay, JSON.stringify({ lat, lng }), landmark_notes, cid]
    );
  } else {
    let extra = [];
    try {
      extra = JSON.parse(customer.additional_locations_json || "[]");
    } catch {}
    extra.push(newLoc);
    await db.run("UPDATE customers SET additional_locations_json = ? WHERE id = ?", [JSON.stringify(extra), cid]);
  }

  await logActivity(req.user.id, req.user.username, req.user.role, "LOCATION_PIN", `Saved delivery pin "${label}" for ${customer.name}`, "Location");
  res.status(201).json({ location: newLoc });
}));

app.put("/api/locations/:id", requireAuth, requireStaff, asyncHandler(async (req, res) => {
  const locId = String(req.params.id);
  const label = String(req.body?.label || "").trim();
  const address = String(req.body?.address || "").trim();
  const barangay = String(req.body?.barangay || "").trim();
  const landmark_notes = String(req.body?.landmark_notes || "").trim();
  const lat = Number(req.body?.lat || 10.1935);
  const lng = Number(req.body?.lng || 122.8586);
  const is_primary = Boolean(req.body?.is_primary);

  const customers = await db.all("SELECT * FROM customers");
  for (const c of customers) {
    if (locId === `loc_${c.id}_primary`) {
      await db.run(
        `UPDATE customers SET
          primary_address = COALESCE(NULLIF(?, ''), primary_address),
          barangay = COALESCE(NULLIF(?, ''), barangay),
          coordinates_json = ?,
          delivery_notes = ?
         WHERE id = ?`,
        [address, barangay, JSON.stringify({ lat, lng }), landmark_notes, c.id]
      );
      await logActivity(req.user.id, req.user.username, req.user.role, "LOCATION_UPDATE", `Updated primary pin for ${c.name}`, "Location");
      return res.json({ ok: true });
    }
    try {
      const list = JSON.parse(c.additional_locations_json || "[]");
      const idx = list.findIndex((l, i) => (l.id || `loc_${c.id}_extra_${i}`) === locId);
      if (idx !== -1) {
        list[idx] = {
          ...list[idx],
          id: locId,
          label: label || list[idx].label,
          address: address || list[idx].address,
          barangay: barangay || list[idx].barangay,
          landmark_notes,
          lat,
          lng,
          is_primary: is_primary ? 1 : 0
        };
        await db.run("UPDATE customers SET additional_locations_json = ? WHERE id = ?", [JSON.stringify(list), c.id]);
        await logActivity(req.user.id, req.user.username, req.user.role, "LOCATION_UPDATE", `Updated delivery pin "${list[idx].label}" for ${c.name}`, "Location");
        return res.json({ ok: true });
      }
    } catch {}
  }
  res.status(404).json({ error: "Location not found." });
}));

app.delete("/api/locations/:id", requireAuth, requireStaff, asyncHandler(async (req, res) => {
  const locId = String(req.params.id);
  const customers = await db.all("SELECT * FROM customers");
  for (const c of customers) {
    if (locId === `loc_${c.id}_primary`) {
      await db.run("UPDATE customers SET coordinates_json = NULL WHERE id = ?", [c.id]);
      await logActivity(req.user.id, req.user.username, req.user.role, "LOCATION_DELETE", `Removed primary pin for ${c.name}`, "Location");
      return res.json({ ok: true });
    }
    try {
      const list = JSON.parse(c.additional_locations_json || "[]");
      const filtered = list.filter((l) => l.id !== locId);
      if (filtered.length !== list.length) {
        await db.run("UPDATE customers SET additional_locations_json = ? WHERE id = ?", [JSON.stringify(filtered), c.id]);
        await logActivity(req.user.id, req.user.username, req.user.role, "LOCATION_DELETE", `Removed location pin for ${c.name}`, "Location");
        return res.json({ ok: true });
      }
    } catch {}
  }
  res.status(404).json({ error: "Location not found." });
}));

app.get("/api/customers/:id/history", requireAuth, asyncHandler(async (req, res) => {
  const cid = String(req.params.id);
  const customer = await db.get("SELECT * FROM customers WHERE id = ?", [cid]);
  if (!customer) {
    res.status(404).json({ error: "Customer not found." });
    return;
  }
  const sales = await db.all("SELECT *, transaction_number as receipt_no, staff_name as recorded_by_name FROM sales WHERE customer_id = ? ORDER BY date DESC, time DESC", [cid]);
  const enrichedSales = await Promise.all(
    sales.map(async (s) => ({
      ...s,
      items: await db.all("SELECT * FROM sale_items WHERE sale_id = ?", [s.id])
    }))
  );

  const orders = await db.all("SELECT *, order_number as order_no FROM orders WHERE customer_id = ? ORDER BY date DESC, time DESC", [cid]);
  const enrichedOrders = await Promise.all(
    orders.map(async (o) => ({
      ...o,
      items: await db.all("SELECT * FROM order_items WHERE order_id = ?", [o.id])
    }))
  );

  const payments = orders.filter((o) => o.payment_status === "Paid" || o.payment_status === "Partial").map((o, idx) => ({
    id: `pay_${o.id}`,
    payment_no: `PAY-2026-${String(idx + 1).padStart(4, "0")}`,
    order_id: o.id,
    order_no: o.order_number,
    customer_id: o.customer_id,
    amount: o.payment_status === "Paid" ? o.total_amount : o.total_amount / 2,
    method: o.payment_method,
    reference_note: "Recorded payment",
    created_at: `${o.date} ${o.time}`
  }));

  const deliveries = orders.filter((o) => o.order_type === "Delivery").map((o) => ({
    id: o.id,
    delivery_no: `DEL-${o.order_number.replace(/^ORD-/, "")}`,
    order_no: o.order_number,
    address: o.delivery_address,
    status: o.status,
    assigned_personnel: o.assigned_personnel,
    created_at: `${o.date} ${o.time}`
  }));

  const containers = await db.all("SELECT * FROM containers WHERE customer_id = ? ORDER BY date DESC", [cid]);

  res.json({
    customer: { ...customer, address: customer.primary_address, locations: extractLocations(customer) },
    sales: enrichedSales,
    orders: enrichedOrders,
    payments,
    deliveries,
    containers
  });
}));

// -------------------------------------------------------------
// Sales (POS) Routes (ERD: sales & sale_items)
// -------------------------------------------------------------
app.get("/api/sales", requireAuth, asyncHandler(async (_req, res) => {
  const rows = await db.all(
    `SELECT *, transaction_number as receipt_no, staff_name as recorded_by_name
     FROM sales
     WHERE COALESCE(NULLIF(TRIM(order_type), ''), 'Walk-in') = 'Walk-in'
       AND COALESCE(notes, '') NOT LIKE 'Customer Order %'
     ORDER BY date DESC, time DESC, id DESC`
  );
  const sales = await Promise.all(
    rows.map(async (s) => {
      const items = await db.all("SELECT * FROM sale_items WHERE sale_id = ?", [s.id]);
      return {
        ...s,
        created_at: `${s.date} ${s.time}`,
        status:
          s.payment_status === "Voided"
            ? "voided"
            : s.payment_status === "Unpaid"
            ? "unpaid"
            : s.payment_status === "Partial"
            ? "partial"
            : "completed",
        print_count: 0,
        items
      };
    })
  );
  res.json({ sales });
}));

app.post("/api/sales", requireAuth, requireStaff, asyncHandler(async (req, res) => {
  const staff = req.user;
  const customer_id = req.body?.customer_id ? String(req.body.customer_id) : null;
  const payment_method = String(req.body?.payment_method || "Cash");
  const itemsInput = Array.isArray(req.body?.items) ? req.body.items : [];

  if (itemsInput.length === 0) {
    res.status(400).json({ error: "Add at least one item to record a sale." });
    return;
  }
  let customer_name = "Walk-in Customer";
  let customer_type = "walk-in";
  if (customer_id) {
    const cust = await db.get("SELECT name, customer_type FROM customers WHERE id = ?", [customer_id]);
    if (cust) {
      customer_name = cust.name;
      customer_type = cust.customer_type;
    }
  }

  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const timeStr = now.toISOString().slice(11, 16);
  const saleId = generateId("sale");
  const txNumber = await nextCode("SL", "sales", "transaction_number");

  try {
    await db.transaction(async () => {
      let subtotal = 0;
      const prepared = [];

      for (const item of itemsInput) {
        const prod = await db.get("SELECT * FROM products WHERE id = ?", [item.product_id]);
        if (!prod) throw new Error("Selected product not found.");
        const qty = Number(item.quantity);
        if (qty <= 0 || qty > prod.stock) {
          throw new Error(`Insufficient stock for "${prod.name}" (Available: ${prod.stock}).`);
        }
        const lineTotal = Number(prod.price) * qty;
        subtotal += lineTotal;
        prepared.push({ prod, qty, lineTotal });
      }

      await db.run(
        `INSERT INTO sales (
          id, transaction_number, date, time, customer_id, customer_name, customer_type,
          order_type, subtotal, discount, delivery_fee, container_deposit, total_amount,
          amount_paid, change_amount, payment_method, payment_status, staff_name,
          is_vending_machine_consolidated, vending_machine_id, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'Walk-in', ?, 0.00, 0.00, 0.00, ?, ?, 0.00, ?, 'Paid', ?, 0, NULL, ?)`,
        [
          saleId,
          txNumber,
          today,
          timeStr,
          customer_id,
          customer_name,
          customer_type,
          subtotal,
          subtotal,
          subtotal,
          payment_method,
          staff.name,
          req.body?.notes || "Counter sale"
        ]
      );

      for (const p of prepared) {
        await db.run(
          `INSERT INTO sale_items (id, sale_id, product_id, product_name, quantity, unit_price, unit, is_water, requires_container_swap, total)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            generateId("sit"),
            saleId,
            p.prod.id,
            p.prod.name,
            p.qty,
            p.prod.price,
            p.prod.unit,
            p.prod.is_water,
            p.prod.requires_container_swap,
            p.lineTotal
          ]
        );
        await db.run("UPDATE products SET stock = stock - ? WHERE id = ?", [p.qty, p.prod.id]);
        await db.run(
          `INSERT INTO stock_movements (id, date, product_id, product_name, movement_type, quantity, previous_stock, new_stock, reference_no, supplier_or_party, staff_name, notes)
           VALUES (?, ?, ?, ?, 'sale_deduction', ?, ?, ?, ?, ?, ?, ?)`,
          [
            generateId("mov"),
            now.toISOString(),
            p.prod.id,
            p.prod.name,
            -p.qty,
            p.prod.stock,
            p.prod.stock - p.qty,
            txNumber,
            customer_name,
            staff.name,
            `Sold via ${txNumber}`
          ]
        );
      }
    });

    const sale = await db.get(
      "SELECT *, transaction_number as receipt_no, staff_name as recorded_by_name FROM sales WHERE id = ?",
      [saleId]
    );
    await logActivity(
      staff.id,
      staff.username,
      staff.role,
      "SALE_RECORD",
      `Recorded POS sale ${txNumber} for ₱${Number(sale.total_amount || 0).toFixed(2)}`,
      "Sales"
    );
    const items = await db.all("SELECT * FROM sale_items WHERE sale_id = ?", [saleId]);
    res.status(201).json({
      sale: {
        ...sale,
        created_at: `${sale.date} ${sale.time}`,
        status: "completed",
        print_count: 0,
        items
      }
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : "Unable to save sale." });
  }
}));

app.post("/api/sales/:id/void", requireAuth, requireStaff, asyncHandler(async (req, res) => {
  const staff = req.user;
  const id = String(req.params.id);
  const reason = String(req.body?.reason || "").trim();
  const sale = await db.get("SELECT * FROM sales WHERE id = ?", [id]);
  if (!sale) return res.status(404).json({ error: "Sale not found." });
  if (sale.payment_status === "Voided") return res.status(400).json({ error: "Sale is already voided." });

  const items = await db.all("SELECT * FROM sale_items WHERE sale_id = ?", [id]);
  const nextNotes = sale.notes ? `${sale.notes} [VOIDED: ${reason}]` : `[VOIDED: ${reason}]`;
  const nowIso = new Date().toISOString();
  await db.transaction(async () => {
    for (const item of items) {
      const prod = await db.get("SELECT stock FROM products WHERE id = ?", [item.product_id]);
      if (prod) {
        const prevStock = Number(prod.stock || 0);
        const qty = Number(item.quantity || 0);
        const nextStock = prevStock + qty;
        await db.run("UPDATE products SET stock = ? WHERE id = ?", [nextStock, item.product_id]);
        await db.run(
          `INSERT INTO stock_movements (id, date, product_id, product_name, movement_type, quantity, previous_stock, new_stock, reference_no, supplier_or_party, staff_name, notes)
           VALUES (?, ?, ?, ?, 'sale_void_return', ?, ?, ?, ?, ?, ?, ?)`,
          [generateId("mov"), nowIso, item.product_id, item.product_name, qty, prevStock, nextStock, sale.transaction_number, sale.customer_name, staff.name, `Restored upon voiding ${sale.transaction_number}`]
        );
      }
    }
    await db.run("UPDATE sales SET payment_status = 'Voided', notes = ? WHERE id = ?", [nextNotes, id]);
    await logActivity(staff.id, staff.username, staff.role, "SALE_VOID", `Voided receipt ${sale.transaction_number}. Reason: ${reason}`, "Sales");
  });
  res.json({ ok: true, message: `Voided ${sale.transaction_number}` });
}));

// -------------------------------------------------------------
// Vending Machines & Vending Sales Routes (ERD: vending_machines)
// -------------------------------------------------------------
const VALID_VM_STATUSES = new Set(["operational", "maintenance", "out_of_service"]);

function formatVendingMachine(vm) {
  let lat = 10.1935;
  let lng = 122.8586;
  try {
    const parsed = JSON.parse(vm.coordinates_json || "{}");
    if (parsed.lat !== undefined) lat = Number(parsed.lat);
    if (parsed.lng !== undefined) lng = Number(parsed.lng);
  } catch {}
  return {
    ...vm,
    lat,
    lng
  };
}

app.get("/api/vending-machines", requireAuth, asyncHandler(async (_req, res) => {
  const rows = await db.all(`
    SELECT vm.*,
      (SELECT COUNT(*) FROM vending_sales vs WHERE vs.machine_id = vm.id) as sales_count
    FROM vending_machines vm
    ORDER BY vm.code ASC, vm.id ASC
  `);
  res.json({ machines: rows.map(formatVendingMachine) });
}));

app.post("/api/vending-machines", requireAuth, requireAdmin, asyncHandler(async (req, res) => {
  const admin = req.user;
  const name = String(req.body?.name || "").trim();
  const location_name = String(req.body?.location_name || "").trim();
  const barangay = String(req.body?.barangay || "Brgy. Poblacion").trim();
  const rawCode = String(req.body?.code || "").trim();
  const water_capacity_liters = Number(req.body?.water_capacity_liters ?? 500);
  const current_water_level_liters = Number(req.body?.current_water_level_liters ?? water_capacity_liters);
  const coin_capacity = Number(req.body?.coin_capacity ?? 5000);
  const price_per_liter = Number(req.body?.price_per_liter ?? 2);
  const status = String(req.body?.status || "operational").trim();
  const notes = String(req.body?.notes || "").trim() || null;
  const lat = Number(req.body?.lat ?? 10.1935);
  const lng = Number(req.body?.lng ?? 122.8586);

  if (!name || !location_name || !barangay) {
    return res.status(400).json({ error: "Machine name, location name, and barangay are required." });
  }
  if (!VALID_VM_STATUSES.has(status)) {
    return res.status(400).json({ error: "Invalid vending machine status." });
  }
  if (Number.isNaN(water_capacity_liters) || water_capacity_liters <= 0 || Number.isNaN(price_per_liter) || price_per_liter <= 0) {
    return res.status(400).json({ error: "Water capacity and price per liter must be positive numbers." });
  }

  let code = rawCode;
  if (!code) {
    const cntRow = await db.get("SELECT COUNT(*) as cnt FROM vending_machines");
    const count = Number(cntRow?.cnt || 0);
    code = `VND-BIN-${String(count + 1).padStart(2, "0")}`;
  }
  const dup = await db.get("SELECT id FROM vending_machines WHERE LOWER(code) = LOWER(?)", [code]);
  if (dup) {
    return res.status(409).json({ error: `A vending machine with code "${code}" already exists.` });
  }

  const id = generateId("vm");
  const today = new Date().toISOString().slice(0, 10);
  await db.run(
    `INSERT INTO vending_machines (
      id, code, name, location_name, barangay, coordinates_json,
      water_capacity_liters, current_water_level_liters, coin_capacity, current_coin_total,
      price_per_liter, total_lifetime_sales, status, last_serviced, last_collection_date, notes
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0.00, ?, 0.00, ?, ?, ?, ?)`,
    [
      id,
      code,
      name,
      location_name,
      barangay,
      JSON.stringify({ lat, lng }),
      water_capacity_liters,
      Math.max(0, current_water_level_liters),
      Math.max(0, coin_capacity),
      price_per_liter,
      status,
      today,
      today,
      notes
    ]
  );

  await logActivity(admin.id, admin.username, admin.role, "VENDO_CREATE", `Added vending machine "${name}" (${code})`, "Vending");
  const created = await db.get("SELECT *, 0 as sales_count FROM vending_machines WHERE id = ?", [id]);
  res.status(201).json({ machine: formatVendingMachine(created) });
}));

app.put("/api/vending-machines/:id", requireAuth, requireAdmin, asyncHandler(async (req, res) => {
  const admin = req.user;
  const id = String(req.params.id);
  const existing = await db.get("SELECT * FROM vending_machines WHERE id = ?", [id]);
  if (!existing) return res.status(404).json({ error: "Vending machine not found." });

  const code = String(req.body?.code || existing.code).trim();
  const name = String(req.body?.name || existing.name).trim();
  const location_name = String(req.body?.location_name || existing.location_name).trim();
  const barangay = String(req.body?.barangay || existing.barangay).trim();
  const water_capacity_liters = Number(req.body?.water_capacity_liters ?? existing.water_capacity_liters);
  const current_water_level_liters = Number(req.body?.current_water_level_liters ?? existing.current_water_level_liters);
  const coin_capacity = Number(req.body?.coin_capacity ?? existing.coin_capacity);
  const price_per_liter = Number(req.body?.price_per_liter ?? existing.price_per_liter);
  const status = String(req.body?.status || existing.status).trim();
  const notes = req.body?.notes !== undefined ? (String(req.body.notes).trim() || null) : existing.notes;
  const last_serviced = String(req.body?.last_serviced || (status === "operational" && existing.status === "maintenance" ? new Date().toISOString().slice(0, 10) : existing.last_serviced));

  const currentCoords = formatVendingMachine(existing);
  const lat = Number(req.body?.lat ?? currentCoords.lat);
  const lng = Number(req.body?.lng ?? currentCoords.lng);

  if (!name || !location_name || !barangay || !code) {
    return res.status(400).json({ error: "Code, name, location name, and barangay are required." });
  }
  if (!VALID_VM_STATUSES.has(status)) {
    return res.status(400).json({ error: "Invalid vending machine status." });
  }
  const dup = await db.get("SELECT id FROM vending_machines WHERE LOWER(code) = LOWER(?) AND id != ?", [code, id]);
  if (dup) {
    return res.status(409).json({ error: `Another vending machine already uses code "${code}".` });
  }

  await db.run(
    `UPDATE vending_machines SET
      code = ?, name = ?, location_name = ?, barangay = ?, coordinates_json = ?,
      water_capacity_liters = ?, current_water_level_liters = ?, coin_capacity = ?,
      price_per_liter = ?, status = ?, last_serviced = ?, notes = ?
    WHERE id = ?`,
    [
      code,
      name,
      location_name,
      barangay,
      JSON.stringify({ lat, lng }),
      water_capacity_liters,
      Math.max(0, current_water_level_liters),
      Math.max(0, coin_capacity),
      price_per_liter,
      status,
      last_serviced,
      notes,
      id
    ]
  );

  await logActivity(admin.id, admin.username, admin.role, "VENDO_UPDATE", `Updated vending machine "${name}" (${code}, status: ${status})`, "Vending");
  const updated = await db.get(
    "SELECT *, (SELECT COUNT(*) FROM vending_sales WHERE machine_id = vending_machines.id) as sales_count FROM vending_machines WHERE id = ?",
    [id]
  );
  res.json({ machine: formatVendingMachine(updated) });
}));

app.patch("/api/vending-machines/:id/status", requireAuth, requireAdmin, asyncHandler(async (req, res) => {
  const admin = req.user;
  const id = String(req.params.id);
  const status = String(req.body?.status || "").trim();
  if (!VALID_VM_STATUSES.has(status)) {
    return res.status(400).json({ error: "Status must be operational, maintenance, or out_of_service." });
  }
  const existing = await db.get("SELECT * FROM vending_machines WHERE id = ?", [id]);
  if (!existing) return res.status(404).json({ error: "Vending machine not found." });

  const today = new Date().toISOString().slice(0, 10);
  const nextServiced = status === "maintenance" || (existing.status === "maintenance" && status === "operational") ? today : existing.last_serviced;
  await db.run("UPDATE vending_machines SET status = ?, last_serviced = ? WHERE id = ?", [status, nextServiced, id]);
  await logActivity(admin.id, admin.username, admin.role, "VENDO_STATUS", `Changed "${existing.name}" status from ${existing.status} to ${status}`, "Vending");
  const updated = await db.get(
    "SELECT *, (SELECT COUNT(*) FROM vending_sales WHERE machine_id = vending_machines.id) as sales_count FROM vending_machines WHERE id = ?",
    [id]
  );
  res.json({ machine: formatVendingMachine(updated) });
}));

app.delete("/api/vending-machines/:id", requireAuth, requireAdmin, asyncHandler(async (req, res) => {
  const admin = req.user;
  const id = String(req.params.id);
  const existing = await db.get("SELECT * FROM vending_machines WHERE id = ?", [id]);
  if (!existing) return res.status(404).json({ error: "Vending machine not found." });

  const salesCntRow = await db.get("SELECT COUNT(*) as cnt FROM vending_sales WHERE machine_id = ?", [id]);
  const salesCount = Number(salesCntRow?.cnt || 0);
  if (salesCount > 0) {
    return res.status(409).json({
      hasSalesHistory: true,
      error: `Cannot delete "${existing.name}" because it has ${salesCount} recorded collection entry(ies). Set its status to Out of Service instead to preserve sales history.`
    });
  }

  await db.run("DELETE FROM vending_machines WHERE id = ?", [id]);
  await logActivity(admin.id, admin.username, admin.role, "VENDO_DELETE", `Deleted vending machine "${existing.name}" (${existing.code})`, "Vending");
  res.json({ ok: true });
}));

app.get("/api/vending-sales", requireAuth, asyncHandler(async (_req, res) => {
  const machines = await db.all(
    "SELECT *, current_water_level_liters as stock_qty, 50 as min_stock_level FROM vending_machines WHERE status != 'out_of_service' ORDER BY code ASC, id ASC"
  );
  const rawSales = await db.all(`
    SELECT vs.*, vs.coins_collected as amount, vs.date as sale_date, COALESCE(vm.location_name, '') as location_name
    FROM vending_sales vs
    LEFT JOIN vending_machines vm ON vm.id = vs.machine_id
    ORDER BY vs.date DESC, vs.id DESC
  `);
  const vendingSales = rawSales.map((vs) => ({
    ...vs,
    status: String(vs.notes || "").includes("[VOIDED:") ? "voided" : "completed"
  }));
  res.json({ machines, vendingSales });
}));

app.post("/api/vending-sales", requireAuth, requireStaff, asyncHandler(async (req, res) => {
  const staff = req.user;
  const machine_id = String(req.body?.machine_id || "");
  const amount = Number(req.body?.amount ?? req.body?.coins_collected);
  const date = String(req.body?.sale_date || req.body?.date || new Date().toISOString().slice(0, 10));
  const notes = String(req.body?.notes || "").trim();
  const allowDuplicate = Boolean(req.body?.allowDuplicate);

  const machine = await db.get("SELECT * FROM vending_machines WHERE id = ?", [machine_id]);
  if (!machine) return res.status(404).json({ error: "Vending machine not found." });
  if (machine.status === "out_of_service") {
    return res.status(400).json({ error: `"${machine.name}" is marked Out of Service and cannot accept new collections.` });
  }
  if (Number.isNaN(amount) || amount < 0) return res.status(400).json({ error: "Amount must be a valid non-negative number." });

  if (!allowDuplicate) {
    const existing = await db.get(
      "SELECT id, coins_collected FROM vending_sales WHERE machine_id = ? AND date = ? AND COALESCE(notes, '') NOT LIKE '%[VOIDED:%'",
      [machine.id, date]
    );
    if (existing) {
      return res.status(409).json({
        duplicate: true,
        error: `A collection entry (₱${Number(existing.coins_collected).toFixed(2)}) already exists for ${machine.name} on ${date}. Save an additional entry anyway?`
      });
    }
  }

  const id = generateId("vsl");
  await db.transaction(async () => {
    await db.run(
      `INSERT INTO vending_sales (id, machine_id, machine_name, date, coins_collected, water_dispensed_liters, meter_reading_start, meter_reading_end, water_refilled_liters, recorded_by, notes)
       VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?)`,
      [id, machine.id, machine.name, date, amount, Math.round(amount / (Number(machine.price_per_liter) || 2)), staff.name, notes]
    );
    await db.run(
      "UPDATE vending_machines SET total_lifetime_sales = total_lifetime_sales + ?, last_collection_date = ? WHERE id = ?",
      [amount, date, machine.id]
    );
    await logActivity(staff.id, staff.username, staff.role, "VENDO_COLLECT", `Collected ₱${amount.toFixed(2)} from ${machine.name}`, "Sales");
  });
  res.status(201).json({ ok: true, id });
}));

app.post("/api/vending-sales/:id/void", requireAuth, requireStaff, asyncHandler(async (req, res) => {
  const id = String(req.params.id);
  const reason = String(req.body?.reason || "").trim();
  const vs = await db.get("SELECT * FROM vending_sales WHERE id = ?", [id]);
  if (!vs) return res.status(404).json({ error: "Vending collection record not found." });
  if (String(vs.notes || "").includes("[VOIDED:")) {
    return res.status(400).json({ error: "Vending collection record is already voided." });
  }

  const nextNotes = vs.notes ? `${vs.notes} [VOIDED: ${reason}]` : `[VOIDED: ${reason}]`;
  await db.transaction(async () => {
    await db.run("UPDATE vending_sales SET notes = ? WHERE id = ?", [nextNotes, id]);
    const vm = await db.get("SELECT total_lifetime_sales FROM vending_machines WHERE id = ?", [vs.machine_id]);
    const nextLifetimeSales = Math.max(0, Number(vm?.total_lifetime_sales || 0) - Number(vs.coins_collected || 0));
    await db.run("UPDATE vending_machines SET total_lifetime_sales = ? WHERE id = ?", [nextLifetimeSales, vs.machine_id]);
    await logActivity(req.user.id, req.user.username, req.user.role, "VENDO_VOID", `Voided collection from ${vs.machine_name} (${reason})`, "Sales");
  });
  res.json({ ok: true });
}));

// -------------------------------------------------------------
// Orders & Order Items Routes (ERD: orders & order_items)
// -------------------------------------------------------------
app.get("/api/orders", requireAuth, asyncHandler(async (_req, res) => {
  const rows = await db.all("SELECT o.*, o.order_number as order_no FROM orders o ORDER BY o.date DESC, o.time DESC, o.id DESC");
  const orders = await Promise.all(
    rows.map(async (o) => {
      const items = await db.all("SELECT * FROM order_items WHERE order_id = ?", [o.id]);
      const totalAmt = Number(o.total_amount || 0);
      const amountPaid = o.payment_status === "Paid" ? totalAmt : o.payment_status === "Partial" ? totalAmt / 2 : 0;
      return {
        ...o,
        order_no: o.order_number,
        requested_datetime: o.requested_schedule,
        amount_paid: amountPaid,
        load_units: computeOrderLoadUnits(items),
        items
      };
    })
  );
  res.json({ orders });
}));

app.post("/api/orders", requireAuth, requireStaff, asyncHandler(async (req, res) => {
  const staff = req.user;
  const customer_id = String(req.body?.customer_id);
  const order_type = String(req.body?.order_type || "Delivery");
  const requested_datetime = String(req.body?.requested_datetime || new Date().toISOString());
  const notes = String(req.body?.notes || "").trim();
  const itemsInput = Array.isArray(req.body?.items) ? req.body.items : [];

  if (!customer_id || itemsInput.length === 0) {
    return res.status(400).json({ error: "Customer and at least one product item are required." });
  }
  const cust = await db.get("SELECT * FROM customers WHERE id = ?", [customer_id]);
  if (!cust) return res.status(404).json({ error: "Customer not found." });

  const delivery_location_id = req.body?.delivery_location_id ? String(req.body.delivery_location_id) : null;
  const custLocations = extractLocations(cust);
  const chosenLoc = delivery_location_id
    ? custLocations.find((l) => String(l.id) === delivery_location_id) || custLocations[0]
    : custLocations[0];
  const orderAddress = order_type === "Delivery" && chosenLoc ? chosenLoc.address : cust.primary_address;
  const orderBarangay = order_type === "Delivery" && chosenLoc ? chosenLoc.barangay : cust.barangay;
  const orderCoords = order_type === "Delivery" && chosenLoc
    ? JSON.stringify({ lat: chosenLoc.lat, lng: chosenLoc.lng })
    : cust.coordinates_json || JSON.stringify({ lat: 10.1935, lng: 122.8586 });

  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const timeStr = now.toISOString().slice(11, 16);
  const orderId = generateId("ord");
  const orderNumber = await nextCode("ORD", "orders", "order_number");
  const shareToken = crypto.randomBytes(12).toString("hex");

  try {
    await db.transaction(async () => {
      let subtotal = 0;
      const prepared = [];

      for (const it of itemsInput) {
        const prod = await db.get("SELECT * FROM products WHERE id = ?", [String(it.product_id)]);
        if (!prod) {
          const err = new Error("Product item not found.");
          err.statusCode = 404;
          throw err;
        }
        const qty = Number(it.quantity);
        if (Number.isNaN(qty) || qty <= 0) {
          const err = new Error("Quantity must be greater than zero.");
          err.statusCode = 400;
          throw err;
        }

        if (it.is_container_record) {
          const containerAction = it.container_action; // 'borrowed' or 'customer_owned'
          const actionTypeVal = containerAction === "customer_owned" ? "customer_owned" : "borrowed";
          const statusVal = containerAction === "customer_owned" ? "Customer-Owned" : "Open";

          if (containerAction === "borrowed") {
            const prevStock = Number(prod.stock || 0);
            if (qty > prevStock) {
              const err = new Error(`Insufficient "${prod.name}" containers in stock (Available: ${prevStock}).`);
              err.statusCode = 400;
              throw err;
            }
            const nextStock = prevStock - qty;
            await db.run("UPDATE products SET stock = ? WHERE id = ?", [nextStock, prod.id]);
            await db.run(
              `INSERT INTO stock_movements (id, date, product_id, product_name, movement_type, quantity, previous_stock, new_stock, reference_no, supplier_or_party, staff_name, notes)
               VALUES (?, ?, ?, ?, 'container_borrowed', ?, ?, ?, ?, ?, ?, ?)`,
              [generateId("mov"), now.toISOString(), prod.id, prod.name, -qty, prevStock, nextStock, orderNumber, cust.name, staff.name, `Borrowed via order ${orderNumber}`]
            );
          }

          await db.run(
            `INSERT INTO containers (id, date, customer_id, customer_name, container_type, action_type, quantity, deposit_amount, refund_amount, status, notes, staff_name)
             VALUES (?, ?, ?, ?, ?, ?, ?, 0.00, 0.00, ?, ?, ?)`,
            [
              generateId("cnt"),
              now.toISOString(),
              cust.id,
              cust.name,
              prod.name,
              actionTypeVal,
              qty,
              statusVal,
              `Added via order ${orderNumber}`,
              staff.name
            ]
          );
          continue;
        }

        if (qty > Number(prod.stock || 0)) {
          const err = new Error(`Insufficient stock for "${prod.name}" (Available: ${prod.stock}).`);
          err.statusCode = 400;
          throw err;
        }
        const lineTotal = Number(prod.price) * qty;
        subtotal += lineTotal;
        prepared.push({ prod, qty, lineTotal });
      }

      await db.run(
        `INSERT INTO orders (
          id, order_number, date, time, customer_id, customer_name, customer_phone,
          delivery_address, barangay, coordinates_json, delivery_notes, subtotal, delivery_fee,
          total_amount, payment_method, payment_status, order_type, status, assigned_personnel,
          delivery_vehicle, requested_schedule, estimated_delivery_time, delivered_at,
          containers_to_return_count, containers_returned_count, share_token
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0.00, ?, 'Cash', 'Unpaid', ?, 'Pending', ?, 'Tricycle', ?, 'TBD', NULL, 0, NULL, ?)`,
        [
          orderId,
          orderNumber,
          today,
          timeStr,
          cust.id,
          cust.name,
          cust.contact_number,
          orderAddress,
          orderBarangay,
          orderCoords,
          notes,
          subtotal,
          subtotal,
          order_type,
          req.body?.assigned_personnel ? String(req.body.assigned_personnel).trim() : null,
          requested_datetime,
          shareToken
        ]
      );

      for (const p of prepared) {
        await db.run(
          `INSERT INTO order_items (id, order_id, product_id, product_name, quantity, unit_price, unit, is_water, requires_container_swap, total)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            generateId("oit"),
            orderId,
            p.prod.id,
            p.prod.name,
            p.qty,
            p.prod.price,
            p.prod.unit,
            p.prod.is_water,
            p.prod.requires_container_swap,
            p.lineTotal
          ]
        );
        const currentProd = await db.get("SELECT stock FROM products WHERE id = ?", [p.prod.id]);
        const prevStock = Number(currentProd?.stock || 0);
        if (p.qty > prevStock) {
          const err = new Error(`Insufficient stock for "${p.prod.name}" (Available: ${prevStock}).`);
          err.statusCode = 400;
          throw err;
        }
        const nextStock = prevStock - p.qty;
        await db.run("UPDATE products SET stock = ? WHERE id = ?", [nextStock, p.prod.id]);
        await db.run(
          `INSERT INTO stock_movements (id, date, product_id, product_name, movement_type, quantity, previous_stock, new_stock, reference_no, supplier_or_party, staff_name, notes)
           VALUES (?, ?, ?, ?, 'order_deduction', ?, ?, ?, ?, ?, ?, ?)`,
          [
            generateId("mov"),
            now.toISOString(),
            p.prod.id,
            p.prod.name,
            -p.qty,
            prevStock,
            nextStock,
            orderNumber,
            cust.name,
            staff.name,
            `Ordered via ${orderNumber}`
          ]
        );
      }

      if (prepared.length > 0) {
        const saleId = generateId("sale");
        const txNumber = await nextCode("SL", "sales", "transaction_number");
        await db.run(
          `INSERT INTO sales (
            id, transaction_number, date, time, customer_id, customer_name, customer_type,
            order_type, subtotal, discount, delivery_fee, container_deposit, total_amount,
            amount_paid, change_amount, payment_method, payment_status, staff_name,
            is_vending_machine_consolidated, vending_machine_id, notes
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0.00, 0.00, 0.00, ?, 0.00, 0.00, 'Cash', 'Unpaid', ?, 0, NULL, ?)`,
          [
            saleId,
            txNumber,
            today,
            timeStr,
            cust.id,
            cust.name,
            cust.customer_type || "regular",
            order_type,
            subtotal,
            subtotal,
            staff.name,
            notes ? `Customer Order ${orderNumber}: ${notes}` : `Customer Order ${orderNumber}`
          ]
        );
        for (const p of prepared) {
          await db.run(
            `INSERT INTO sale_items (id, sale_id, product_id, product_name, quantity, unit_price, unit, is_water, requires_container_swap, total)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              generateId("sit"),
              saleId,
              p.prod.id,
              p.prod.name,
              p.qty,
              p.prod.price,
              p.prod.unit,
              p.prod.is_water,
              p.prod.requires_container_swap,
              p.lineTotal
            ]
          );
        }
      }
    });
  } catch (err) {
    return res.status(err?.statusCode || 400).json({ error: err instanceof Error ? err.message : "Unable to create order." });
  }

  await logActivity(staff.id, staff.username, staff.role, "ORDER_CREATE", `Created order ${orderNumber} for ${cust.name}`, "Orders");
  const order = await db.get("SELECT *, order_number as order_no FROM orders WHERE id = ?", [orderId]);
  const items = await db.all("SELECT * FROM order_items WHERE order_id = ?", [orderId]);
  res.status(201).json({ order: { ...order, order_no: order.order_number, items } });
}));

app.put("/api/orders/:id", requireAuth, requireStaff, asyncHandler(async (req, res) => {
  const staff = req.user;
  const id = String(req.params.id);
  const target = await db.get("SELECT * FROM orders WHERE id = ?", [id]);
  if (!target) return res.status(404).json({ error: "Order not found." });

  const status = req.body?.status || target.status;
  if (status === "Completed" && target.payment_status !== "Paid") {
    return res.status(400).json({ error: "Cannot mark an unpaid or partially paid order as Completed." });
  }
  const order_type = req.body?.order_type || target.order_type;
  const requested_schedule = req.body?.requested_datetime || req.body?.requested_schedule || target.requested_schedule;
  const notes = req.body?.notes !== undefined ? String(req.body.notes) : target.delivery_notes;
  const delivery_location_id = req.body?.delivery_location_id ? String(req.body.delivery_location_id) : null;
  const itemsInput = Array.isArray(req.body?.items) ? req.body.items : null;

  let delivery_address = target.delivery_address;
  let barangay = target.barangay;
  let coordinates_json = target.coordinates_json;

  if (order_type === "Delivery" && delivery_location_id && target.customer_id) {
    const cust = await db.get("SELECT * FROM customers WHERE id = ?", [target.customer_id]);
    if (cust) {
      const chosenLoc = extractLocations(cust).find((l) => String(l.id) === delivery_location_id);
      if (chosenLoc) {
        delivery_address = chosenLoc.address;
        barangay = chosenLoc.barangay;
        coordinates_json = JSON.stringify({ lat: chosenLoc.lat, lng: chosenLoc.lng });
      }
    }
  }

  try {
    await db.transaction(async () => {
      let nextSubtotal = Number(target.subtotal || 0);
      const prepared = [];

      if (itemsInput && itemsInput.length > 0) {
        nextSubtotal = 0;
        for (const it of itemsInput) {
          const prod = await db.get("SELECT * FROM products WHERE id = ?", [String(it.product_id)]);
          if (!prod) {
            const err = new Error("Product item not found.");
            err.statusCode = 404;
            throw err;
          }
          const qty = Number(it.quantity);
          if (Number.isNaN(qty) || qty <= 0) {
            const err = new Error("Quantity must be greater than zero.");
            err.statusCode = 400;
            throw err;
          }
          const lineTotal = Number(prod.price) * qty;
          nextSubtotal += lineTotal;
          prepared.push({ prod, qty, lineTotal });
        }
      }

      const oldItems = await db.all("SELECT * FROM order_items WHERE order_id = ?", [id]);
      const nowIso = new Date().toISOString();

      if (target.status !== "Cancelled" && status === "Cancelled") {
        for (const oldItem of oldItems) {
          const prod = await db.get("SELECT stock FROM products WHERE id = ?", [oldItem.product_id]);
          if (prod) {
            const prevStock = Number(prod.stock || 0);
            const qty = Number(oldItem.quantity || 0);
            const nextStock = prevStock + qty;
            await db.run("UPDATE products SET stock = ? WHERE id = ?", [nextStock, oldItem.product_id]);
            await db.run(
              `INSERT INTO stock_movements (id, date, product_id, product_name, movement_type, quantity, previous_stock, new_stock, reference_no, supplier_or_party, staff_name, notes)
               VALUES (?, ?, ?, ?, 'order_cancel_return', ?, ?, ?, ?, ?, ?, ?)`,
              [generateId("mov"), nowIso, oldItem.product_id, oldItem.product_name, qty, prevStock, nextStock, target.order_number, target.customer_name, staff.name, `Restored from cancelled order ${target.order_number}`]
            );
          }
        }
      } else if (target.status !== "Cancelled" && prepared.length > 0) {
        const oldQtyByProd = new Map();
        for (const oi of oldItems) {
          oldQtyByProd.set(oi.product_id, (oldQtyByProd.get(oi.product_id) || 0) + Number(oi.quantity || 0));
        }
        const newQtyByProd = new Map();
        for (const np of prepared) {
          newQtyByProd.set(np.prod.id, (newQtyByProd.get(np.prod.id) || 0) + np.qty);
        }
        const allProdIds = new Set([...oldQtyByProd.keys(), ...newQtyByProd.keys()]);
        for (const pid of allProdIds) {
          const oldQ = oldQtyByProd.get(pid) || 0;
          const newQ = newQtyByProd.get(pid) || 0;
          const delta = newQ - oldQ;
          if (delta === 0) continue;
          const prod = await db.get("SELECT id, name, stock FROM products WHERE id = ?", [pid]);
          if (!prod) continue;
          const prevStock = Number(prod.stock || 0);
          if (delta > 0 && delta > prevStock) {
            const err = new Error(`Insufficient stock for "${prod.name}" (Available: ${prevStock}).`);
            err.statusCode = 400;
            throw err;
          }
          const nextStock = prevStock - delta;
          await db.run("UPDATE products SET stock = ? WHERE id = ?", [nextStock, pid]);
          await db.run(
            `INSERT INTO stock_movements (id, date, product_id, product_name, movement_type, quantity, previous_stock, new_stock, reference_no, supplier_or_party, staff_name, notes)
             VALUES (?, ?, ?, ?, 'order_adjustment', ?, ?, ?, ?, ?, ?, ?)`,
            [generateId("mov"), nowIso, pid, prod.name, -delta, prevStock, nextStock, target.order_number, target.customer_name, staff.name, `Adjusted via edit of ${target.order_number}`]
          );
        }
      }

      await db.run(
        `UPDATE orders SET
          status = ?, order_type = ?, requested_schedule = ?, delivery_notes = ?,
          delivery_address = ?, barangay = ?, coordinates_json = ?,
          subtotal = ?, total_amount = ?
        WHERE id = ?`,
        [
          status,
          order_type,
          requested_schedule,
          notes,
          delivery_address,
          barangay,
          coordinates_json,
          nextSubtotal,
          nextSubtotal + Number(target.delivery_fee || 0),
          id
        ]
      );

      if (prepared.length > 0) {
        await db.run("DELETE FROM order_items WHERE order_id = ?", [id]);
        for (const p of prepared) {
          await db.run(
            `INSERT INTO order_items (id, order_id, product_id, product_name, quantity, unit_price, unit, is_water, requires_container_swap, total)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              generateId("oit"),
              id,
              p.prod.id,
              p.prod.name,
              p.qty,
              p.prod.price,
              p.prod.unit,
              p.prod.is_water,
              p.prod.requires_container_swap,
              p.lineTotal
            ]
          );
        }
      }

      const linkedSale = await db.get(
        "SELECT id, payment_status FROM sales WHERE notes = ? OR notes LIKE ?",
        [`Customer Order ${target.order_number}`, `Customer Order ${target.order_number}: %`]
      );
      if (target.status !== "Cancelled" && status === "Cancelled") {
        await db.run("UPDATE delivery_batches SET status = 'Cancelled' WHERE order_id = ?", [id]);
        if (linkedSale) {
          await db.run("UPDATE sales SET payment_status = 'Voided' WHERE id = ?", [linkedSale.id]);
        }
      } else if (linkedSale) {
        const nextTotal = nextSubtotal + Number(target.delivery_fee || 0);
        if (linkedSale.payment_status === "Paid") {
          await db.run(
            "UPDATE sales SET order_type = ?, subtotal = ?, total_amount = ?, amount_paid = ? WHERE id = ?",
            [order_type, nextSubtotal, nextTotal, nextTotal, linkedSale.id]
          );
        } else {
          await db.run(
            "UPDATE sales SET order_type = ?, subtotal = ?, total_amount = ? WHERE id = ?",
            [order_type, nextSubtotal, nextTotal, linkedSale.id]
          );
        }
        if (prepared.length > 0) {
          await db.run("DELETE FROM sale_items WHERE sale_id = ?", [linkedSale.id]);
          for (const p of prepared) {
            await db.run(
              `INSERT INTO sale_items (id, sale_id, product_id, product_name, quantity, unit_price, unit, is_water, requires_container_swap, total)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                generateId("sit"),
                linkedSale.id,
                p.prod.id,
                p.prod.name,
                p.qty,
                p.prod.price,
                p.prod.unit,
                p.prod.is_water,
                p.prod.requires_container_swap,
                p.lineTotal
              ]
            );
          }
        }
      }
    });
  } catch (err) {
    return res.status(err?.statusCode || 400).json({ error: err instanceof Error ? err.message : "Unable to update order." });
  }

  await logActivity(staff.id, staff.username, staff.role, "ORDER_UPDATE", `Updated order ${target.order_number}`, "Orders");
  res.json({ ok: true });
}));

app.post("/api/orders/:id/cancel", requireAuth, requireStaff, asyncHandler(async (req, res) => {
  const staff = req.user;
  const id = String(req.params.id);
  const reason = String(req.body?.reason || "Cancelled by staff").trim();
  const target = await db.get("SELECT id, order_number, customer_name, status, delivery_notes FROM orders WHERE id = ?", [id]);
  if (!target) return res.status(404).json({ error: "Order not found." });
  if (target.status === "Cancelled") return res.status(400).json({ error: "Order is already cancelled." });

  const nextNotes = target.delivery_notes
    ? `${target.delivery_notes} [CANCELLED: ${reason}]`
    : `[CANCELLED: ${reason}]`;
  const nowIso = new Date().toISOString();

  await db.transaction(async () => {
    const items = await db.all("SELECT * FROM order_items WHERE order_id = ?", [id]);
    for (const item of items) {
      const prod = await db.get("SELECT stock FROM products WHERE id = ?", [item.product_id]);
      if (prod) {
        const prevStock = Number(prod.stock || 0);
        const qty = Number(item.quantity || 0);
        const nextStock = prevStock + qty;
        await db.run("UPDATE products SET stock = ? WHERE id = ?", [nextStock, item.product_id]);
        await db.run(
          `INSERT INTO stock_movements (id, date, product_id, product_name, movement_type, quantity, previous_stock, new_stock, reference_no, supplier_or_party, staff_name, notes)
           VALUES (?, ?, ?, ?, 'order_cancel_return', ?, ?, ?, ?, ?, ?, ?)`,
          [generateId("mov"), nowIso, item.product_id, item.product_name, qty, prevStock, nextStock, target.order_number, target.customer_name, staff.name, `Restored upon cancelling ${target.order_number}`]
        );
      }
    }
    await db.run("UPDATE orders SET status = 'Cancelled', delivery_notes = ? WHERE id = ?", [nextNotes, id]);
    await db.run("UPDATE delivery_batches SET status = 'Cancelled' WHERE order_id = ?", [id]);
    await db.run(
      "UPDATE sales SET payment_status = 'Voided' WHERE notes = ? OR notes LIKE ?",
      [`Customer Order ${target.order_number}`, `Customer Order ${target.order_number}: %`]
    );
  });

  await logActivity(staff.id, staff.username, staff.role, "ORDER_CANCEL", `Cancelled order ${target.order_number || id} (${reason})`, "Orders");
  res.json({ ok: true });
}));

// -------------------------------------------------------------
// Payments Route (Recorded on Order / Sale)
// -------------------------------------------------------------
app.get("/api/payments", requireAuth, asyncHandler(async (_req, res) => {
  const paidOrders = await db.all("SELECT * FROM orders WHERE payment_status IN ('Paid', 'Partial') ORDER BY date DESC, time DESC");
  const payments = paidOrders.map((o, idx) => {
    const totalAmt = Number(o.total_amount || 0);
    return {
      id: `pay_${o.id}`,
      payment_no: `PAY-2026-${String(idx + 1).padStart(4, "0")}`,
      order_id: o.id,
      order_no: o.order_number,
      customer_id: o.customer_id,
      customer_name: o.customer_name,
      amount: o.payment_status === "Paid" ? totalAmt : totalAmt / 2,
      method: o.payment_method || "Cash",
      reference_note: "Recorded order payment",
      created_at: `${o.date} ${o.time}`
    };
  });
  res.json({ payments });
}));

app.post("/api/payments", requireAuth, requireDeliveryAccess, asyncHandler(async (req, res) => {
  const actor = req.user;
  const order_id = String(req.body?.order_id);
  const amount = Number(req.body?.amount);
  const method = String(req.body?.method || "Cash");

  const order = await db.get("SELECT * FROM orders WHERE id = ?", [order_id]);
  if (!order) return res.status(404).json({ error: "Order not found." });
  if (actor.role === "Driver" && order.order_type !== "Delivery") {
    return res.status(403).json({ error: "Drivers can only record payments for delivery orders." });
  }
  if (Number.isNaN(amount) || amount < 0) return res.status(400).json({ error: "Amount must be a valid non-negative number." });

  const nextStatus = amount >= Number(order.total_amount || 0) ? "Paid" : "Partial";
  const amountPaid = nextStatus === "Paid" ? Number(order.total_amount || 0) : Number(order.total_amount || 0) / 2;
  await db.run("UPDATE orders SET payment_status = ?, payment_method = ? WHERE id = ?", [nextStatus, method, order.id]);
  await db.run(
    "UPDATE sales SET payment_status = ?, amount_paid = ?, payment_method = ? WHERE notes = ? OR notes LIKE ?",
    [nextStatus, amountPaid, method, `Customer Order ${order.order_number}`, `Customer Order ${order.order_number}: %`]
  );
  await logActivity(
    actor.id,
    actor.username,
    actor.role,
    "PAYMENT_RECORD",
    `Recorded ₱${amount.toFixed(2)} payment for order ${order.order_number}`,
    "Orders"
  );
  res.status(201).json({ ok: true, orderPaymentStatus: nextStatus });
}));

// -------------------------------------------------------------
// Containers Tracking Routes (ERD: containers)
// -------------------------------------------------------------
function parseContainerQuantities(r) {
  const isBorrowed = r.action_type === "borrowed";
  const qty = Number(r.quantity || 0);
  let qtyReturned = r.action_type === "returned" ? qty : 0;
  let qtyDamaged = 0;

  if (isBorrowed && r.status === "Closed") {
    const detailedMatch = String(r.notes || "").match(/\[Returned\s+(\d+)\s+good,\s*(\d+)\s+damaged\]/i);
    const legacyMatch = String(r.notes || "").match(/\[Returned\s+(\d+)\s+units\]/i);
    if (detailedMatch) {
      qtyReturned = Number(detailedMatch[1] || 0);
      qtyDamaged = Number(detailedMatch[2] || 0);
    } else if (legacyMatch) {
      qtyReturned = Number(legacyMatch[1] || 0);
    } else {
      qtyReturned = qty;
    }
  }

  const qtyBorrowed = isBorrowed ? qty : 0;
  const qtyCustomerOwned = r.action_type === "customer_owned" ? qty : 0;
  const qtyUnreturned = isBorrowed ? Math.max(0, qtyBorrowed - qtyReturned - qtyDamaged) : 0;
  return {
    isBorrowed,
    qtyBorrowed,
    qtyReturned,
    qtyDamaged,
    qtyUnreturned,
    qtyCustomerOwned
  };
}

app.get("/api/containers", requireAuth, asyncHandler(async (_req, res) => {
  const containerProducts = await db.all("SELECT *, stock as stock_qty FROM products WHERE category = 'Water Container'");
  const rawRecords = await db.all("SELECT * FROM containers ORDER BY date DESC, id DESC");

  const records = rawRecords.map((r) => {
    const q = parseContainerQuantities(r);
    return {
      id: r.id,
      customer_id: r.customer_id,
      customer_name: r.customer_name,
      product_name: r.container_type,
      record_type: r.action_type === "customer_owned" ? "customer_owned" : "borrowed",
      is_borrowed: q.isBorrowed,
      qty_borrowed: Number(r.quantity || 0),
      qty_returned: q.qtyReturned,
      qty_damaged: q.qtyDamaged,
      status: r.status,
      notes: r.notes,
      created_at: r.date,
      updated_at: r.date
    };
  });

  res.json({ containerProducts, records });
}));

app.post("/api/containers", requireAuth, requireStaff, asyncHandler(async (req, res) => {
  const staff = req.user;
  const customer_id = String(req.body?.customer_id);
  const product_id = req.body?.product_id ? String(req.body.product_id) : "";
  const record_type = String(req.body?.record_type || "borrowed");
  const quantity = Number(req.body?.quantity || 1);
  const notes = String(req.body?.notes || "").trim();

  if (Number.isNaN(quantity) || quantity <= 0) {
    return res.status(400).json({ error: "Quantity must be greater than zero." });
  }
  const cust = await db.get("SELECT name FROM customers WHERE id = ?", [customer_id]);
  if (!cust) return res.status(404).json({ error: "Customer not found." });

  const id = generateId("cnt");
  const now = new Date().toISOString();

  try {
    await db.transaction(async () => {
      const containerProd = product_id
        ? await db.get("SELECT * FROM products WHERE id = ?", [product_id])
        : await db.get("SELECT * FROM products WHERE category = 'Water Container' ORDER BY id ASC LIMIT 1");
      const containerLabel = containerProd?.name || "5-Gallon Container";

      if (record_type !== "customer_owned" && containerProd) {
        const prevStock = Number(containerProd.stock || 0);
        if (quantity > prevStock) {
          const err = new Error(`Insufficient "${containerProd.name}" containers in stock (Available: ${prevStock}).`);
          err.statusCode = 400;
          throw err;
        }
        const nextStock = prevStock - quantity;
        await db.run("UPDATE products SET stock = ? WHERE id = ?", [nextStock, containerProd.id]);
        await db.run(
          `INSERT INTO stock_movements (id, date, product_id, product_name, movement_type, quantity, previous_stock, new_stock, reference_no, supplier_or_party, staff_name, notes)
           VALUES (?, ?, ?, ?, 'container_borrowed', ?, ?, ?, ?, ?, ?, ?)`,
          [generateId("mov"), now, containerProd.id, containerProd.name, -quantity, prevStock, nextStock, id, cust.name, staff.name, `Borrowed by ${cust.name}`]
        );
      }

      await db.run(
        `INSERT INTO containers (id, date, customer_id, customer_name, container_type, action_type, quantity, deposit_amount, refund_amount, status, notes, staff_name)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0.00, 0.00, ?, ?, ?)`,
        [
          id,
          now,
          customer_id,
          cust.name,
          containerLabel,
          record_type === "customer_owned" ? "customer_owned" : "borrowed",
          quantity,
          record_type === "customer_owned" ? "Customer-Owned" : "Open",
          notes,
          staff.name
        ]
      );
    });
  } catch (err) {
    return res.status(err?.statusCode || 400).json({ error: err instanceof Error ? err.message : "Unable to record container." });
  }

  await logActivity(staff.id, staff.username, staff.role, "CONTAINER_TRACK", `Recorded ${quantity} ${record_type} containers for ${cust.name}`, "Containers");
  res.status(201).json({ ok: true });
}));

app.post("/api/containers/:id/return", requireAuth, requireStaff, asyncHandler(async (req, res) => {
  const staff = req.user;
  const id = String(req.params.id);
  const retGood = Math.max(0, Number(req.body?.returned_good ?? 0));
  const retDamaged = Math.max(0, Number(req.body?.returned_damaged ?? 0));
  const extraNote = String(req.body?.notes || "").trim();
  const target = await db.get("SELECT * FROM containers WHERE id = ?", [id]);
  if (!target) return res.status(404).json({ error: "Container record not found." });
  if (target.status === "Closed") return res.status(400).json({ error: "Container record is already closed." });

  const nowIso = new Date().toISOString();
  const summaryTag = `[Returned ${retGood} good, ${retDamaged} damaged]${extraNote ? ` ${extraNote}` : ""}`;
  const nextNotes = target.notes ? `${target.notes} ${summaryTag}` : summaryTag;

  await db.transaction(async () => {
    if (retGood > 0 && target.action_type === "borrowed") {
      let prod = await db.get("SELECT * FROM products WHERE name = ? LIMIT 1", [target.container_type]);
      if (!prod) {
        prod = await db.get("SELECT * FROM products WHERE category = 'Water Container' ORDER BY id ASC LIMIT 1");
      }
      if (prod) {
        const prevStock = Number(prod.stock || 0);
        const nextStock = prevStock + retGood;
        await db.run("UPDATE products SET stock = ? WHERE id = ?", [nextStock, prod.id]);
        await db.run(
          `INSERT INTO stock_movements (id, date, product_id, product_name, movement_type, quantity, previous_stock, new_stock, reference_no, supplier_or_party, staff_name, notes)
           VALUES (?, ?, ?, ?, 'container_returned', ?, ?, ?, ?, ?, ?, ?)`,
          [generateId("mov"), nowIso, prod.id, prod.name, retGood, prevStock, nextStock, id, target.customer_name, staff.name, `Returned by ${target.customer_name}`]
        );
      }
    }
    await db.run("UPDATE containers SET status = 'Closed', notes = ? WHERE id = ?", [nextNotes, id]);
  });

  await logActivity(staff.id, staff.username, staff.role, "CONTAINER_RETURN", `Recorded container return for ${target.customer_name}`, "Containers");
  res.json({ ok: true });
}));

// -------------------------------------------------------------
// Deliveries Routes (ERD: mapped from orders with order_type = 'Delivery')
// -------------------------------------------------------------
app.get("/api/deliveries", requireAuth, asyncHandler(async (_req, res) => {
  const deliveries = await buildDeliveryRecords();

  res.json({
    deliveries,
    personnelRoster: await getDeliveryPersonnelRoster(),
    drivers: await getDeliveryDrivers()
  });
}));

app.post("/api/deliveries", requireAuth, requireStaff, asyncHandler(async (req, res) => {
  const order_id = String(req.body?.order_id);
  const personnel = String(req.body?.assigned_personnel || "").trim() || null;
  const schedule = String(req.body?.scheduled_datetime || new Date().toISOString());
  const notes = req.body?.notes !== undefined ? String(req.body.notes) : null;
  const allowOverload = Boolean(req.body?.allowOverload);

  const order = await db.get("SELECT * FROM orders WHERE id = ?", [order_id]);
  if (!order) {
    res.status(404).json({ error: "Order not found." });
    return;
  }
  const items = await db.all("SELECT * FROM order_items WHERE order_id = ?", [order_id]);
  const capCheck = await checkDriverCapacityForAssignment(personnel, order_id, items);
  if (capCheck.overload && !allowOverload) {
    res.status(409).json({
      overload: true,
      current_load: capCheck.driver.current_load,
      order_load: capCheck.orderLoad,
      projected_load: capCheck.projectedLoad,
      max_load_capacity: capCheck.driver.max_load_capacity,
      vehicle_type: capCheck.driver.vehicle_type,
      error: `${capCheck.driver.name}'s ${capCheck.driver.vehicle_type} would exceed max load (${capCheck.projectedLoad} / ${capCheck.driver.max_load_capacity} units).`
    });
    return;
  }

  const nextVehicle = capCheck.isDriverAccount
    ? capCheck.driver.vehicle_type
    : order.delivery_vehicle || DEFAULT_VEHICLE_TYPE;

  await db.run(
    "UPDATE orders SET assigned_personnel = ?, delivery_vehicle = ?, requested_schedule = ?, status = 'Pending', delivery_notes = COALESCE(?, delivery_notes) WHERE id = ?",
    [personnel, nextVehicle, schedule, notes, order_id]
  );
  await logActivity(req.user.id, req.user.username, req.user.role, "DELIVERY_SCHEDULE", `Scheduled delivery ${order_id}${personnel ? ` with ${personnel}` : ""}`, "Deliveries");
  res.status(201).json({ ok: true });
}));

app.post("/api/deliveries/split", requireAuth, requireStaff, asyncHandler(async (req, res) => {
  const order_id = String(req.body?.order_id || "").trim();
  const batchesInput = Array.isArray(req.body?.batches) ? req.body.batches : [];
  const allowOverload = Boolean(req.body?.allowOverload);

  const order = await db.get("SELECT * FROM orders WHERE id = ?", [order_id]);
  if (!order) {
    return res.status(404).json({ error: "Order not found." });
  }
  if (order.order_type !== "Delivery") {
    return res.status(400).json({ error: "Only delivery orders can be split into batches." });
  }
  if (order.status === "Cancelled" || order.status === "Delivered") {
    return res.status(400).json({ error: `Cannot split a ${order.status.toLowerCase()} delivery.` });
  }

  const existingBatches = await db.all("SELECT id, status FROM delivery_batches WHERE order_id = ?", [order_id]);
  if (existingBatches.some((b) => b.status === "Delivered")) {
    return res.status(400).json({ error: "Cannot re-split an order that already has delivered batches." });
  }

  const items = await db.all("SELECT * FROM order_items WHERE order_id = ?", [order_id]);
  const totalOrderLoad = computeOrderLoadUnits(items);
  if (totalOrderLoad < 2) {
    return res.status(400).json({ error: "Order load must be at least 2 containers to split into batches." });
  }
  if (batchesInput.length < 2) {
    return res.status(400).json({ error: "Provide at least 2 delivery batches to split this order." });
  }

  const drivers = await getDeliveryDrivers();
  const driverByName = new Map(
    drivers.map((d) => [String(d.name || "").trim().toLowerCase(), d])
  );

  // Track max batch load per driver within this split (supports multi-trip on same driver without summing trips)
  // plus existing load from OTHER orders.
  const currentOtherLoadByDriver = new Map();
  for (const d of drivers) {
    const key = String(d.name || "").trim().toLowerCase();
    // Exclude load already counted for this exact order if previously assigned
    let existingOrderLoadOnDriver = 0;
    if (existingBatches.length === 0 && String(order.assigned_personnel || "").trim().toLowerCase() === key) {
      existingOrderLoadOnDriver = totalOrderLoad;
    }
    currentOtherLoadByDriver.set(key, Math.max(0, Number(d.current_load || 0) - existingOrderLoadOnDriver));
  }

  let sumLoads = 0;
  const preparedBatches = [];
  for (let i = 0; i < batchesInput.length; i++) {
    const raw = batchesInput[i] || {};
    const loadUnits = Math.floor(Number(raw.load_units));
    if (!Number.isFinite(loadUnits) || loadUnits < 1) {
      return res.status(400).json({ error: `Batch ${i + 1} must have at least 1 container.` });
    }
    sumLoads += loadUnits;

    const assignedRaw = String(raw.assigned_personnel || "").trim();
    const assigned = assignedRaw && assignedRaw.toLowerCase() !== "unassigned" ? assignedRaw : null;
    const schedule = String(raw.scheduled_datetime || order.requested_schedule || new Date().toISOString()).trim();
    const batchNotes = raw.notes !== undefined ? String(raw.notes).trim() : (order.delivery_notes || "");
    let vehicle = order.delivery_vehicle || DEFAULT_VEHICLE_TYPE;

    if (assigned) {
      const drv = driverByName.get(assigned.toLowerCase());
      if (drv) {
        vehicle = drv.vehicle_type || DEFAULT_VEHICLE_TYPE;
        const otherLoad = currentOtherLoadByDriver.get(assigned.toLowerCase()) || 0;
        const projectedTripLoad = otherLoad + loadUnits;
        if (projectedTripLoad > drv.max_load_capacity && !allowOverload) {
          return res.status(409).json({
            overload: true,
            batch_number: i + 1,
            driver: drv.name,
            projected_load: projectedTripLoad,
            max_load_capacity: drv.max_load_capacity,
            error: `Batch ${i + 1} (${loadUnits} containers) puts ${drv.name}'s ${vehicle} over max load (${projectedTripLoad} / ${drv.max_load_capacity}). Reduce the batch load or pick another driver.`
          });
        }
      }
    }

    preparedBatches.push({
      id: generateId("dlb"),
      batch_number: i + 1,
      total_batches: batchesInput.length,
      batch_load_units: loadUnits,
      assigned_personnel: assigned,
      delivery_vehicle: vehicle,
      requested_schedule: schedule,
      delivery_notes: batchNotes || null,
      share_token: crypto.randomBytes(12).toString("hex")
    });
  }

  if (sumLoads !== totalOrderLoad) {
    return res.status(400).json({
      error: `Batch container counts (${sumLoads}) must equal the order total (${totalOrderLoad} containers).`
    });
  }

  await db.transaction(async () => {
    await db.run("DELETE FROM delivery_batches WHERE order_id = ?", [order_id]);
    for (const b of preparedBatches) {
      await db.run(
        `INSERT INTO delivery_batches (
          id, order_id, batch_number, total_batches, batch_load_units,
          assigned_personnel, delivery_vehicle, requested_schedule, status,
          delivery_notes, delivered_at, share_token
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Pending', ?, NULL, ?)`,
        [
          b.id,
          order_id,
          b.batch_number,
          b.total_batches,
          b.batch_load_units,
          b.assigned_personnel,
          b.delivery_vehicle,
          b.requested_schedule,
          b.delivery_notes,
          b.share_token
        ]
      );
    }
    await syncParentOrderStatusFromBatches(order_id, req.user.name);
  });

  await logActivity(
    req.user.id,
    req.user.username,
    req.user.role,
    "DELIVERY_SPLIT",
    `Split ${order.order_number} (${totalOrderLoad} containers) into ${preparedBatches.length} batches`,
    "Deliveries"
  );

  res.status(201).json({ ok: true, batches: preparedBatches });
}));

app.put("/api/deliveries/:id", requireAuth, requireDeliveryAccess, asyncHandler(async (req, res) => {
  const id = String(req.params.id);
  const actor = req.user;
  const batch = await db.get("SELECT * FROM delivery_batches WHERE id = ?", [id]);
  const order = batch
    ? await db.get("SELECT * FROM orders WHERE id = ?", [batch.order_id])
    : await db.get("SELECT * FROM orders WHERE id = ?", [id]);

  if (!order) {
    res.status(404).json({ error: "Delivery order not found." });
    return;
  }

  const targetRecord = batch || order;
  const status = req.body?.status;
  const personnel = req.body?.assigned_personnel;
  const schedule = req.body?.scheduled_datetime;
  const notes = req.body?.notes;
  const cancel_reason = req.body?.cancel_reason;
  const allowOverload = Boolean(req.body?.allowOverload);

  const DRIVER_ALLOWED_STATUSES = new Set(["Pending", "Preparing", "Out for Delivery", "Delivered"]);

  if (actor.role === "Driver") {
    if (status && !DRIVER_ALLOWED_STATUSES.has(status)) {
      res.status(403).json({ error: "Drivers cannot cancel or assign invalid statuses." });
      return;
    }
    if (schedule || cancel_reason) {
      res.status(403).json({ error: "Rescheduling and cancelling require Staff or Administrator permission." });
      return;
    }
    if (personnel && String(personnel).trim() !== actor.name) {
      res.status(403).json({ error: "Drivers can only claim unassigned deliveries for themselves." });
      return;
    }
    if (personnel && (!targetRecord.assigned_personnel || targetRecord.assigned_personnel === "Unassigned")) {
      const items = await db.all("SELECT * FROM order_items WHERE order_id = ?", [order.id]);
      const capCheck = await checkDriverCapacityForAssignment(actor.name, id, items);
      if (capCheck.overload) {
        res.status(400).json({
          overload: true,
          current_load: capCheck.driver.current_load,
          order_load: capCheck.orderLoad,
          projected_load: capCheck.projectedLoad,
          max_load_capacity: capCheck.driver.max_load_capacity,
          error: `Cannot claim: this adds ${capCheck.orderLoad} load units and goes over your max capacity (${capCheck.projectedLoad} / ${capCheck.driver.max_load_capacity}).`
        });
        return;
      }
      const nextVehicle = capCheck.isDriverAccount ? capCheck.driver.vehicle_type : targetRecord.delivery_vehicle || DEFAULT_VEHICLE_TYPE;
      if (batch) {
        await db.run("UPDATE delivery_batches SET assigned_personnel = ?, delivery_vehicle = ? WHERE id = ?", [actor.name, nextVehicle, id]);
      } else {
        await db.run("UPDATE orders SET assigned_personnel = ?, delivery_vehicle = ? WHERE id = ?", [actor.name, nextVehicle, id]);
      }
      await logActivity(actor.id, actor.username, actor.role, "DELIVERY_CLAIM", `Claimed delivery ${order.order_number}${batch ? ` (Batch ${batch.batch_number})` : ""}`, "Deliveries");
    }
    if (status) {
      const deliveredAt = status === "Delivered" ? new Date().toISOString() : null;
      if (batch) {
        await db.run("UPDATE delivery_batches SET status = ?, delivered_at = COALESCE(?, delivered_at) WHERE id = ?", [status, deliveredAt, id]);
        await syncParentOrderStatusFromBatches(order.id, actor.name);
      } else {
        await db.run("UPDATE orders SET status = ?, delivered_at = COALESCE(?, delivered_at) WHERE id = ?", [status, deliveredAt, id]);
      }
      await logActivity(actor.id, actor.username, actor.role, "DELIVERY_STATUS", `Updated delivery ${order.order_number}${batch ? ` Batch ${batch.batch_number}` : ""} status to ${status}`, "Deliveries");
    }
    if (notes !== undefined) {
      if (batch) {
        await db.run("UPDATE delivery_batches SET delivery_notes = ? WHERE id = ?", [String(notes), id]);
      } else {
        await db.run("UPDATE orders SET delivery_notes = ? WHERE id = ?", [String(notes), id]);
      }
    }
    res.json({ ok: true });
    return;
  }

  let capCheckForStaff = null;
  if (personnel && status !== "Cancelled") {
    const items = await db.all("SELECT * FROM order_items WHERE order_id = ?", [order.id]);
    capCheckForStaff = await checkDriverCapacityForAssignment(personnel, id, items);
    if (capCheckForStaff.overload && !allowOverload) {
      res.status(409).json({
        overload: true,
        current_load: capCheckForStaff.driver.current_load,
        order_load: capCheckForStaff.orderLoad,
        projected_load: capCheckForStaff.projectedLoad,
        max_load_capacity: capCheckForStaff.driver.max_load_capacity,
        vehicle_type: capCheckForStaff.driver.vehicle_type,
        error: `${capCheckForStaff.driver.name}'s ${capCheckForStaff.driver.vehicle_type} would exceed max load (${capCheckForStaff.projectedLoad} / ${capCheckForStaff.driver.max_load_capacity} units).`
      });
      return;
    }
  }

  await db.transaction(async () => {
    if (batch) {
      if (status) {
        const deliveredAt = status === "Delivered" ? new Date().toISOString() : null;
        await db.run("UPDATE delivery_batches SET status = ?, delivered_at = COALESCE(?, delivered_at) WHERE id = ?", [status, deliveredAt, id]);
        await logActivity(actor.id, actor.username, actor.role, "DELIVERY_STATUS", `Updated delivery ${order.order_number} Batch ${batch.batch_number} status to ${status}`, "Deliveries");
      }
      if (personnel) {
        const nextVehicle = capCheckForStaff?.isDriverAccount
          ? capCheckForStaff.driver.vehicle_type
          : batch.delivery_vehicle || DEFAULT_VEHICLE_TYPE;
        await db.run("UPDATE delivery_batches SET assigned_personnel = ?, delivery_vehicle = ? WHERE id = ?", [personnel, nextVehicle, id]);
      }
      if (schedule) {
        await db.run("UPDATE delivery_batches SET requested_schedule = ? WHERE id = ?", [schedule, id]);
      }
      if (notes !== undefined) {
        await db.run("UPDATE delivery_batches SET delivery_notes = ? WHERE id = ?", [String(notes), id]);
      }
      if (cancel_reason) {
        const existingB = await db.get("SELECT delivery_notes FROM delivery_batches WHERE id = ?", [id]);
        const nextNotes = existingB?.delivery_notes
          ? `${existingB.delivery_notes} [CANCELLED: ${cancel_reason}]`
          : `[CANCELLED: ${cancel_reason}]`;
        await db.run("UPDATE delivery_batches SET delivery_notes = ? WHERE id = ?", [nextNotes, id]);
      }
      await syncParentOrderStatusFromBatches(order.id, actor.name);
      return;
    }

    if (status === "Cancelled" && order.status !== "Cancelled") {
      const items = await db.all("SELECT * FROM order_items WHERE order_id = ?", [id]);
      const nowIso = new Date().toISOString();
      for (const item of items) {
        const prod = await db.get("SELECT stock FROM products WHERE id = ?", [item.product_id]);
        if (prod) {
          const prevStock = Number(prod.stock || 0);
          const qty = Number(item.quantity || 0);
          const nextStock = prevStock + qty;
          await db.run("UPDATE products SET stock = ? WHERE id = ?", [nextStock, item.product_id]);
          await db.run(
            `INSERT INTO stock_movements (id, date, product_id, product_name, movement_type, quantity, previous_stock, new_stock, reference_no, supplier_or_party, staff_name, notes)
             VALUES (?, ?, ?, ?, 'order_cancel_return', ?, ?, ?, ?, ?, ?, ?)`,
            [generateId("mov"), nowIso, item.product_id, item.product_name, qty, prevStock, nextStock, order.order_number, order.customer_name, actor.name, `Restored upon cancelling delivery ${order.order_number}`]
          );
        }
      }
    }
    if (status) {
      const deliveredAt = status === "Delivered" ? new Date().toISOString() : null;
      await db.run("UPDATE orders SET status = ?, delivered_at = COALESCE(?, delivered_at) WHERE id = ?", [status, deliveredAt, id]);
      await logActivity(actor.id, actor.username, actor.role, "DELIVERY_STATUS", `Updated delivery ${order.order_number} status to ${status}`, "Deliveries");
    }
    if (personnel) {
      const nextVehicle = capCheckForStaff?.isDriverAccount
        ? capCheckForStaff.driver.vehicle_type
        : order.delivery_vehicle || DEFAULT_VEHICLE_TYPE;
      await db.run("UPDATE orders SET assigned_personnel = ?, delivery_vehicle = ? WHERE id = ?", [personnel, nextVehicle, id]);
    }
    if (schedule) {
      await db.run("UPDATE orders SET requested_schedule = ? WHERE id = ?", [schedule, id]);
    }
    if (notes !== undefined) {
      await db.run("UPDATE orders SET delivery_notes = ? WHERE id = ?", [String(notes), id]);
    }
    if (cancel_reason) {
      const existing = await db.get("SELECT delivery_notes FROM orders WHERE id = ?", [id]);
      const nextNotes = existing?.delivery_notes
        ? `${existing.delivery_notes} [CANCELLED: ${cancel_reason}]`
        : `[CANCELLED: ${cancel_reason}]`;
      await db.run("UPDATE orders SET delivery_notes = ? WHERE id = ?", [nextNotes, id]);
    }
  });
  res.json({ ok: true });
}));

app.patch("/api/driver/availability", requireAuth, requireDeliveryAccess, asyncHandler(async (req, res) => {
  const actor = req.user;
  const availability = String(req.body?.availability || "").trim();
  if (!VALID_DRIVER_AVAILABILITY.has(availability)) {
    res.status(400).json({ error: "Availability must be Available, On Delivery, On Break, or Off Duty." });
    return;
  }

  let targetId = actor.id;
  if (actor.role === "Driver") {
    if (req.body?.driver_id && String(req.body.driver_id).trim() !== actor.id) {
      res.status(403).json({ error: "Drivers can only update their own availability." });
      return;
    }
  } else {
    targetId = String(req.body?.driver_id || "").trim();
    if (!targetId) {
      res.status(400).json({ error: "driver_id is required when updating driver availability." });
      return;
    }
  }

  const targetDriver = await db.get("SELECT id, name, role, status FROM users WHERE id = ?", [targetId]);
  if (!targetDriver || targetDriver.role !== "Driver") {
    res.status(404).json({ error: "Driver account not found." });
    return;
  }
  if (targetDriver.status !== "active") {
    res.status(400).json({ error: "Cannot set availability on a deactivated driver account." });
    return;
  }

  await db.run("UPDATE users SET availability = ? WHERE id = ?", [availability, targetId]);
  await logActivity(
    actor.id,
    actor.username,
    actor.role,
    "DRIVER_AVAILABILITY",
    `Updated driver ${targetDriver.name} availability to ${availability}`,
    "Deliveries"
  );

  res.json({
    ok: true,
    driver_id: targetId,
    availability,
    drivers: await getDeliveryDrivers()
  });
}));

app.patch("/api/driver/capacity", requireAuth, requireDeliveryAccess, asyncHandler(async (req, res) => {
  const actor = req.user;
  let targetId = actor.id;
  if (actor.role === "Driver") {
    if (req.body?.driver_id && String(req.body.driver_id).trim() !== actor.id) {
      res.status(403).json({ error: "Drivers can only update their own vehicle and load capacity." });
      return;
    }
  } else {
    targetId = String(req.body?.driver_id || "").trim();
    if (!targetId) {
      res.status(400).json({ error: "driver_id is required when updating driver load capacity." });
      return;
    }
  }

  const targetDriver = await db.get(
    "SELECT id, name, role, status, vehicle_type, min_load_capacity, max_load_capacity FROM users WHERE id = ?",
    [targetId]
  );
  if (!targetDriver || targetDriver.role !== "Driver") {
    res.status(404).json({ error: "Driver account not found." });
    return;
  }
  if (targetDriver.status !== "active") {
    res.status(400).json({ error: "Cannot update capacity on a deactivated driver account." });
    return;
  }

  const parsed = parseCapacityPayload(req.body, targetDriver);
  if (parsed.error) {
    res.status(400).json({ error: parsed.error });
    return;
  }

  await db.run(
    "UPDATE users SET vehicle_type = ?, min_load_capacity = ?, max_load_capacity = ? WHERE id = ?",
    [parsed.vehicleType, parsed.minLoad, parsed.maxLoad, targetId]
  );
  await logActivity(
    actor.id,
    actor.username,
    actor.role,
    "DRIVER_CAPACITY",
    `Updated ${targetDriver.name} vehicle to ${parsed.vehicleType} (Min ${parsed.minLoad}, Max ${parsed.maxLoad})`,
    "Deliveries"
  );

  res.json({
    ok: true,
    driver_id: targetId,
    vehicle_type: parsed.vehicleType,
    min_load_capacity: parsed.minLoad,
    max_load_capacity: parsed.maxLoad,
    drivers: await getDeliveryDrivers()
  });
}));

app.post("/api/deliveries/optimize-route", requireAuth, requireDeliveryAccess, asyncHandler(async (req, res) => {
  const station = await getStationInfo();
  const originLat = Number(req.body?.originLat);
  const originLng = Number(req.body?.originLng);
  const origin = {
    name: String(req.body?.originLabel || "").trim() || station.name || "Aqua Fabz Station",
    lat: Number.isFinite(originLat) ? originLat : Number(station.lat || STATION_INFO.lat),
    lng: Number.isFinite(originLng) ? originLng : Number(station.lng || STATION_INFO.lng)
  };

  const assignedPersonnelFilter = req.body?.assignedPersonnel
    ? String(req.body.assignedPersonnel).trim()
    : "";
  const requestedIds = Array.isArray(req.body?.deliveryIds)
    ? req.body.deliveryIds.map((id) => String(id))
    : null;

  const stops = await buildDeliveryRecords({
    personnel: assignedPersonnelFilter,
    onlyActive: true,
    deliveryIds: requestedIds
  });

  const plan = optimizeDeliveryRoute({ origin, stops });

  // Attempt road-following enhancement via OSRM (fast timeout, graceful local fallback)
  if (plan.optimizedStops.length >= 1 && plan.optimizedStops.length <= 20) {
    try {
      const coords = [
        `${origin.lng},${origin.lat}`,
        ...plan.optimizedStops.map((s) => `${s.lng},${s.lat}`)
      ].join(";");
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3000);
      const osrmRes = await fetch(
        `https://router.project-osrm.org/route/v1/driving/${coords}?overview=full&geometries=geojson&steps=false`,
        { signal: controller.signal, headers: { "User-Agent": "AquaFabzStation/1.0" } }
      );
      clearTimeout(timer);
      if (osrmRes.ok) {
        const osrmData = await osrmRes.json();
        const route = osrmData?.routes?.[0];
        if (route && Array.isArray(route.geometry?.coordinates) && route.geometry.coordinates.length >= 2) {
          plan.routingMode = "osrm-road";
          plan.polylinePoints = route.geometry.coordinates.map(([lng, lat]) => [lat, lng]);
          const roadTotalKm = Number((Number(route.distance || 0) / 1000).toFixed(3));
          const roadTotalMin = Math.max(1, Math.round(Number(route.duration || 0) / 60));
          if (roadTotalKm > 0) {
            plan.totalDistanceKm = roadTotalKm;
            plan.estimatedMinutes = roadTotalMin;
          }
          if (Array.isArray(route.legs)) {
            let cumKm = 0;
            let cumMin = 0;
            plan.optimizedStops = plan.optimizedStops.map((stop, idx) => {
              const leg = route.legs[idx];
              if (!leg) return stop;
              const legKm = Number((Number(leg.distance || 0) / 1000).toFixed(3));
              const legMin = Math.max(1, Math.round(Number(leg.duration || 0) / 60));
              cumKm += legKm;
              cumMin += legMin;
              return {
                ...stop,
                legDistanceKm: legKm,
                cumulativeDistanceKm: Number(cumKm.toFixed(3)),
                legMinutes: legMin,
                cumulativeMinutes: cumMin,
                ...(idx === 0 ? { distanceFromOriginKm: legKm } : {})
              };
            });
            if (plan.nearestStop && plan.optimizedStops[0]) {
              plan.nearestStop.distanceKm = plan.optimizedStops[0].distanceFromOriginKm;
              plan.nearestStop.estimatedMinutes = plan.optimizedStops[0].legMinutes;
              if (plan.recommendations?.[0]?.type === "nearest") {
                const first = plan.optimizedStops[0];
                plan.recommendations[0].detail = `Go to ${first.delivery_no} (${first.customer_name}) first — ${formatDistance(first.distanceFromOriginKm)} (about ${first.legMinutes || estimateMinutes(first.distanceFromOriginKm)} min) from ${origin.name}.`;
              }
            }
          }
        }
      }
    } catch {
      // Keep local Haversine + 2-Opt route seamlessly when OSRM is unreachable
    }
  }

  const drivers = await getDeliveryDrivers();
  const availableWithSpace = drivers
    .filter((d) => d.availability === "Available" && (d.remaining_capacity || 0) > 0)
    .sort((a, b) => (b.remaining_capacity || 0) - (a.remaining_capacity || 0) || (a.active_deliveries || 0) - (b.active_deliveries || 0));
  const availableDrivers = drivers
    .filter((d) => d.availability === "Available")
    .sort((a, b) => (a.active_deliveries || 0) - (b.active_deliveries || 0));
  const anyWithSpace = drivers
    .filter((d) => (d.remaining_capacity || 0) > 0)
    .sort((a, b) => (b.remaining_capacity || 0) - (a.remaining_capacity || 0));
  const suggestedDriver =
    availableWithSpace[0] ||
    availableDrivers[0] ||
    anyWithSpace[0] ||
    drivers[0] ||
    null;

  const totalLoadUnits = stops.reduce((sum, s) => sum + Number(s.load_units || 0), 0);

  res.json({
    ...plan,
    totalLoadUnits,
    suggestedDriver
  });
}));

// -------------------------------------------------------------
// Print Slips Route
// -------------------------------------------------------------
app.post("/api/print/:type/:id", requireAuth, (_req, res) => {
  res.json({ ok: true, isReprint: false, printCount: 1 });
});

// -------------------------------------------------------------
// Admin Dashboard & Reports Routes
// -------------------------------------------------------------
app.get("/api/admin/dashboard", requireAuth, requireAdmin, asyncHandler(async (_req, res) => {
  const stationSalesRow = await db.get("SELECT COALESCE(SUM(total_amount), 0) as tot FROM sales WHERE payment_status = 'Paid'");
  const vendoSalesRow = await db.get("SELECT COALESCE(SUM(coins_collected), 0) as tot FROM vending_sales WHERE COALESCE(notes, '') NOT LIKE '%[VOIDED:%'");
  const pendingOrdersRow = await db.get("SELECT COUNT(*) as cnt FROM orders WHERE status IN ('Pending', 'Preparing', 'Out for Delivery')");
  const completedDeliveriesRow = await db.get("SELECT COUNT(*) as cnt FROM orders WHERE status = 'Delivered'");
  const lowStock = await db.all("SELECT *, stock as stock_qty, min_stock as min_stock_level FROM products WHERE stock <= min_stock");
  const availableContainersRow = await db.get("SELECT COALESCE(SUM(stock), 0) as tot FROM products WHERE category IN ('Water Container', 'Containers') OR (is_water = 0 AND name LIKE '%Container%')");
  const lowStockVendo = await db.all("SELECT id, name, location_name, current_water_level_liters as stock_qty, 100 as min_stock_level FROM vending_machines WHERE status != 'out_of_service' AND current_water_level_liters <= 100");

  const stationSales = Number(stationSalesRow?.tot || 0);
  const vendoSales = Number(vendoSalesRow?.tot || 0);
  const pendingOrders = Number(pendingOrdersRow?.cnt || 0);
  const completedDeliveries = Number(completedDeliveriesRow?.cnt || 0);
  const availableContainers = Number(availableContainersRow?.tot || 0);

  const customers = await db.all("SELECT coordinates_json, additional_locations_json FROM customers");
  let customerLocationsCount = 0;
  customers.forEach((c) => {
    try {
      const p = JSON.parse(c.coordinates_json || "{}");
      if (p.lat) customerLocationsCount++;
      const extra = JSON.parse(c.additional_locations_json || "[]");
      if (Array.isArray(extra)) customerLocationsCount += extra.length;
    } catch {}
  });

  const complianceRow = await db.get("SELECT COUNT(*) as cnt FROM compliance_logs");
  const complianceCount = Number(complianceRow?.cnt || 0);

  res.json({
    totalSales: stationSales + vendoSales,
    stationSalesTotal: stationSales,
    vendingSalesTotal: vendoSales,
    pendingOrdersCount: pendingOrders,
    completedDeliveriesCount: completedDeliveries,
    availableContainersCount: availableContainers,
    lowStockCount: lowStock.length + lowStockVendo.length,
    customerLocationsCount,
    complianceLogsCount: complianceCount,
    lowStockProducts: lowStock,
    lowStockVendo
  });
}));

app.get("/api/admin/sales-summary", requireAuth, requireAdmin, asyncHandler(async (req, res) => {
  const period = String(req.query.period || "daily");
  const source = String(req.query.source || "all");

  const now = new Date();
  const todayStr = now.toISOString().slice(0, 10);
  let cutoffDate = todayStr;
  if (period === "weekly") {
    const d = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    cutoffDate = d.toISOString().slice(0, 10);
  } else if (period === "monthly") {
    const d = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    cutoffDate = d.toISOString().slice(0, 10);
  }

  let stationSales = [];
  const coveredOrderNumbers = new Set();
  if (source !== "vending") {
    let salesQuery = "SELECT * FROM sales WHERE payment_status != 'Voided'";
    const params = [];
    if (period !== "all") {
      salesQuery += " AND date >= ?";
      params.push(cutoffDate);
    }
    salesQuery += " ORDER BY date DESC, time DESC";
    const rawSales = await db.all(salesQuery, params);

    for (const s of rawSales) {
      const match = String(s.notes || "").match(/^Customer Order (ORD-[A-Za-z0-9-]+)/);
      if (match) {
        coveredOrderNumbers.add(match[1]);
      }
    }

    stationSales = await Promise.all(
      rawSales.map(async (s) => {
        const items = await db.all("SELECT * FROM sale_items WHERE sale_id = ?", [s.id]);
        return {
          id: s.id,
          receipt_no: s.transaction_number,
          customer_id: s.customer_id,
          customer_name: s.customer_name,
          customer_type: s.customer_type,
          order_type: s.order_type || "Walk-in",
          payment_method: s.payment_method,
          payment_status: s.payment_status,
          amount_paid: Number(s.amount_paid || 0),
          total_amount: Number(s.total_amount || 0),
          created_at: s.date ? `${s.date}T${s.time || "12:00"}:00` : new Date().toISOString(),
          date: s.date,
          time: s.time,
          recorded_by_name: s.staff_name,
          notes: s.notes,
          items: items.map((it) => ({
            id: it.id,
            product_name: it.product_name,
            quantity: it.quantity,
            unit_price: Number(it.unit_price || 0),
            line_total: Number(it.total || 0)
          }))
        };
      })
    );
  }

  let orderPayments = [];
  if (source !== "vending") {
    let ordersQuery = "SELECT * FROM orders WHERE payment_status IN ('Paid', 'Partial')";
    const params = [];
    if (period !== "all") {
      ordersQuery += " AND date >= ?";
      params.push(cutoffDate);
    }
    ordersQuery += " ORDER BY date DESC, time DESC";
    const rawOrders = await db.all(ordersQuery, params);

    orderPayments = rawOrders
      .filter((o) => !coveredOrderNumbers.has(o.order_number))
      .map((o) => {
        const amount = o.payment_status === "Paid" ? Number(o.total_amount || 0) : Number(o.total_amount || 0) / 2;
        return {
          id: `pay_${o.id}`,
          payment_no: `PAY-${o.order_number.replace(/^ORD-/, "")}`,
          order_no: o.order_number,
          order_type: o.order_type,
          customer_name: o.customer_name,
          method: o.payment_method,
          created_at: o.date ? `${o.date}T${o.time || "12:00"}:00` : new Date().toISOString(),
          amount,
          order_payment_status: o.payment_status,
          recorded_by_name: o.assigned_personnel || "Staff",
          reference_note: o.delivery_notes || o.delivery_address
        };
      });
  }

  let vendingSales = [];
  if (source !== "station") {
    let vendoQuery = `
      SELECT vs.*, vm.location_name
      FROM vending_sales vs
      LEFT JOIN vending_machines vm ON vs.machine_id = vm.id
      WHERE COALESCE(vs.notes, '') NOT LIKE '%[VOIDED:%'
    `;
    const params = [];
    if (period !== "all") {
      vendoQuery += " AND vs.date >= ?";
      params.push(cutoffDate);
    }
    vendoQuery += " ORDER BY vs.date DESC, vs.id DESC";
    const rawVendo = await db.all(vendoQuery, params);

    vendingSales = rawVendo.map((vs) => ({
      id: vs.id,
      machine_id: vs.machine_id,
      machine_name: vs.machine_name,
      location_name: vs.location_name || "Binalbagan Location",
      sale_date: vs.date,
      created_at: vs.date ? `${vs.date}T12:00:00` : new Date().toISOString(),
      amount: Number(vs.coins_collected || 0),
      water_dispensed_liters: vs.water_dispensed_liters,
      recorded_by_name: vs.recorded_by,
      notes: vs.notes
    }));
  }

  const stationCounterSum = stationSales.reduce(
    (acc, s) => acc + (s.payment_status === "Paid" ? s.total_amount : s.payment_status === "Partial" ? s.amount_paid : 0),
    0
  );
  const orderPaymentsSum = orderPayments.reduce((acc, p) => acc + p.amount, 0);
  const stationTotal = stationCounterSum + orderPaymentsSum;
  const vendingTotal = vendingSales.reduce((acc, vs) => acc + vs.amount, 0);
  const grandTotal = stationTotal + vendingTotal;

  res.json({
    period,
    source,
    grandTotal,
    stationTotal,
    vendingTotal,
    stationSales,
    orderPayments,
    vendingSales
  });
}));

app.get("/api/admin/delivery-areas", requireAuth, requireAdmin, asyncHandler(async (req, res) => {
  const filterBarangay = String(req.query.barangay || "All").trim();
  const pendingOnly = req.query.pendingOnly === "true";

  const customers = await db.all("SELECT * FROM customers");
  const deliveryByCustomerRows = await db.all(`
    SELECT customer_id, COUNT(*) as cnt
    FROM orders
    WHERE order_type = 'Delivery' AND status != 'Cancelled' AND customer_id IS NOT NULL
    GROUP BY customer_id
  `);
  const openByCustomerRows = await db.all(`
    SELECT customer_id, COUNT(*) as cnt
    FROM orders
    WHERE status NOT IN ('Delivered', 'Completed', 'Cancelled') AND customer_id IS NOT NULL
    GROUP BY customer_id
  `);
  const deliveryByBarangayRows = await db.all(`
    SELECT COALESCE(NULLIF(TRIM(barangay), ''), 'Brgy. Poblacion') as barangay, COUNT(*) as cnt
    FROM orders
    WHERE order_type = 'Delivery' AND status != 'Cancelled'
    GROUP BY COALESCE(NULLIF(TRIM(barangay), ''), 'Brgy. Poblacion')
  `);

  const deliveryByCustomer = new Map(deliveryByCustomerRows.map((r) => [r.customer_id, Number(r.cnt || 0)]));
  const openByCustomer = new Map(openByCustomerRows.map((r) => [r.customer_id, Number(r.cnt || 0)]));

  const areaMap = new Map();
  const ensureArea = (bName) => {
    const key = bName || "Brgy. Poblacion";
    if (!areaMap.has(key)) {
      areaMap.set(key, { barangay: key, locations: 0, deliveries: 0 });
    }
    return areaMap.get(key);
  };

  deliveryByBarangayRows.forEach((r) => {
    const entry = ensureArea(r.barangay);
    entry.deliveries = Number(r.cnt || 0);
  });

  const locations = [];
  customers.forEach((c) => {
    const custBarangay = (c.barangay || "Brgy. Poblacion").trim() || "Brgy. Poblacion";
    ensureArea(custBarangay);

    const savedLocs = extractLocations(c);
    const deliveryCount = deliveryByCustomer.get(c.id) || 0;
    const openOrdersCount = openByCustomer.get(c.id) || 0;

    savedLocs.forEach((loc) => {
      const locBarangay = (loc.barangay || custBarangay).trim() || "Brgy. Poblacion";
      ensureArea(locBarangay).locations += 1;

      if (filterBarangay !== "All" && locBarangay !== filterBarangay) return;
      if (pendingOnly && openOrdersCount <= 0) return;

      locations.push({
        ...loc,
        customer_id: c.id,
        customer_name: c.name,
        barangay: locBarangay,
        delivery_count: deliveryCount,
        open_orders_count: openOrdersCount
      });
    });
  });

  const allBarangays = Array.from(areaMap.keys()).sort((a, b) => a.localeCompare(b));
  const areaFrequency = Array.from(areaMap.values()).sort(
    (a, b) => b.deliveries - a.deliveries || b.locations - a.locations || a.barangay.localeCompare(b.barangay)
  );

  res.json({
    station: await getStationInfo(),
    locations,
    allBarangays,
    areaFrequency
  });
}));

app.get("/api/admin/reports", requireAuth, requireAdmin, asyncHandler(async (req, res) => {
  const type = String(req.query.type || "sales");
  const start = String(req.query.start || "").trim();
  const end = String(req.query.end || "").trim();

  if (start && end && end < start) {
    res.status(400).json({ error: "Invalid date range: end date cannot be earlier than start date." });
    return;
  }

  const buildDateFilter = (col) => {
    const clauses = [];
    const params = [];
    if (start) {
      clauses.push(`substr(${col}, 1, 10) >= ?`);
      params.push(start);
    }
    if (end) {
      clauses.push(`substr(${col}, 1, 10) <= ?`);
      params.push(end);
    }
    return {
      where: clauses.length > 0 ? ` WHERE ${clauses.join(" AND ")}` : "",
      and: clauses.length > 0 ? ` AND ${clauses.join(" AND ")}` : "",
      params
    };
  };

  let rows = [];
  let summary = null;
  switch (type) {
    case "sales": {
      const df = buildDateFilter("date");
      rows = await db.all(`SELECT transaction_number as receipt_no, date, time, customer_name, total_amount, payment_method, staff_name FROM sales${df.where} ORDER BY date DESC`, df.params);
      break;
    }
    case "inventory":
      rows = await db.all("SELECT code, name, category, stock as available_stock, min_stock as threshold, unit, price FROM products ORDER BY stock ASC");
      break;
    case "customers": {
      const df = buildDateFilter("registered_date");
      const custRows = await db.all(`SELECT id, name, customer_type, barangay, registered_date FROM customers${df.where} ORDER BY registered_date DESC`, df.params);
      const allContainers = await db.all("SELECT customer_id, action_type, quantity, status, notes FROM containers");
      const byCust = new Map();
      for (const c of allContainers) {
        if (!c.customer_id) continue;
        const q = parseContainerQuantities(c);
        const cur = byCust.get(c.customer_id) || { borrowed: 0, returned: 0, unreturned: 0 };
        cur.borrowed += q.qtyBorrowed;
        cur.returned += q.qtyReturned;
        cur.unreturned += q.qtyUnreturned;
        byCust.set(c.customer_id, cur);
      }
      rows = custRows.map((c) => {
        const counts = byCust.get(c.id) || { borrowed: 0, returned: 0, unreturned: 0 };
        return {
          name: c.name,
          customer_type: c.customer_type,
          barangay: c.barangay,
          containers_borrowed: counts.borrowed,
          containers_returned: counts.returned,
          currently_unreturned: counts.unreturned,
          registered_date: c.registered_date
        };
      });
      break;
    }
    case "products":
      rows = await db.all("SELECT code, name, category, price, cost, stock, unit FROM products ORDER BY name ASC");
      break;
    case "orders": {
      const df = buildDateFilter("date");
      rows = await db.all(`SELECT order_number, date, customer_name, barangay as delivery_area, total_amount, payment_status, status, assigned_personnel FROM orders${df.where} ORDER BY date DESC`, df.params);
      break;
    }
    case "payments": {
      const df = buildDateFilter("date");
      rows = await db.all(`SELECT transaction_number as reference_no, date, customer_name, total_amount as amount, payment_method, staff_name FROM sales${df.where} ORDER BY date DESC`, df.params);
      break;
    }
    case "containers": {
      const df = buildDateFilter("date");
      const rawContainers = await db.all(`SELECT * FROM containers${df.where} ORDER BY date DESC, id DESC`, df.params);
      summary = {
        totalBorrowed: 0,
        totalReturned: 0,
        totalDamaged: 0,
        totalUnreturned: 0,
        totalCustomerOwned: 0
      };
      rows = rawContainers.map((r) => {
        const q = parseContainerQuantities(r);
        summary.totalBorrowed += q.qtyBorrowed;
        summary.totalReturned += q.qtyReturned;
        summary.totalDamaged += q.qtyDamaged;
        summary.totalUnreturned += q.qtyUnreturned;
        summary.totalCustomerOwned += q.qtyCustomerOwned;
        return {
          date: String(r.date || "").slice(0, 10),
          customer_name: r.customer_name,
          container_type: r.container_type,
          action_type: r.action_type,
          borrowed: q.qtyBorrowed,
          returned: q.qtyReturned,
          damaged: q.qtyDamaged,
          unreturned: q.qtyUnreturned,
          status: r.status,
          staff_name: r.staff_name
        };
      });
      break;
    }
    case "deliveries": {
      const df = buildDateFilter("date");
      rows = await db.all(`SELECT order_number as delivery_order, date, customer_name, barangay as delivery_area, assigned_personnel, status, delivered_at FROM orders WHERE order_type = 'Delivery'${df.and} ORDER BY date DESC`, df.params);
      break;
    }
    case "vending": {
      const df = buildDateFilter("date");
      rows = await db.all(`SELECT machine_name, date, coins_collected as total_sales, water_dispensed_liters, recorded_by FROM vending_sales${df.where} ORDER BY date DESC`, df.params);
      break;
    }
    case "locations": {
      const allCust = await db.all("SELECT name, barangay, coordinates_json FROM customers ORDER BY barangay ASC, name ASC");
      rows = allCust.map((c) => {
        let pinStatus = "Not pinned";
        try {
          if (c.coordinates_json) {
            const p = JSON.parse(c.coordinates_json);
            if (p.lat != null && p.lng != null) {
              pinStatus = "Pinned";
            }
          }
        } catch {}
        return {
          customer_name: c.name,
          barangay: c.barangay,
          pin_status: pinStatus
        };
      });
      break;
    }
    case "compliance": {
      const df = buildDateFilter("date");
      rows = await db.all(`SELECT date, log_type, parameter_name, recorded_value, inspector_or_staff, status, notes FROM compliance_logs${df.where} ORDER BY date DESC`, df.params);
      break;
    }
    default:
      rows = await db.all("SELECT transaction_number as receipt_no, date, time, customer_name, total_amount, payment_method, staff_name FROM sales ORDER BY date DESC LIMIT 50");
  }
  res.json({ rows, summary });
}));

app.get("/api/admin/activity-logs", requireAuth, requireAdmin, asyncHandler(async (req, res) => {
  const username = String(req.query.username || "").trim();
  const action = String(req.query.action || "").trim();
  const date = String(req.query.date || "").trim();

  const clauses = [];
  const params = [];
  if (username && username !== "All") {
    clauses.push("user_name = ?");
    params.push(username);
  }
  if (action && action !== "All") {
    clauses.push("action = ?");
    params.push(action);
  }
  if (date) {
    clauses.push("substr(timestamp, 1, 10) = ?");
    params.push(date);
  }

  const where = clauses.length > 0 ? ` WHERE ${clauses.join(" AND ")}` : "";
  const logs = await db.all(
    `SELECT id, timestamp, timestamp as created_at, user_id, user_name as username, user_role, action as action_type, details as description, category
     FROM activity_logs${where}
     ORDER BY timestamp DESC
     LIMIT 200`,
    params
  );

  const userRows = await db.all(
    "SELECT DISTINCT user_name FROM activity_logs WHERE TRIM(COALESCE(user_name, '')) != '' ORDER BY user_name ASC"
  );
  const usernames = userRows.map((r) => r.user_name);

  const actionRows = await db.all(
    "SELECT DISTINCT action FROM activity_logs WHERE TRIM(COALESCE(action, '')) != '' ORDER BY action ASC"
  );
  const actions = actionRows.map((r) => r.action);

  res.json({ logs, usernames, actions });
}));

app.get("/api/search", requireAuth, asyncHandler(async (req, res) => {
  const q = String(req.query.q || "").trim().toLowerCase();
  const status = String(req.query.status || "").trim();
  const customerType = String(req.query.customerType || "").trim();
  const date = String(req.query.date || "").trim();
  const like = `%${q}%`;

  const custClauses = ["(LOWER(name) LIKE ? OR contact_number LIKE ? OR LOWER(primary_address) LIKE ? OR LOWER(barangay) LIKE ?)"];
  const custParams = [like, like, like, like];
  if (customerType && customerType !== "All") {
    custClauses.push("LOWER(customer_type) = LOWER(?)");
    custParams.push(customerType);
  }
  const customers = await db.all(
    `SELECT id, name, contact_number, primary_address as address, customer_type FROM customers WHERE ${custClauses.join(" AND ")} LIMIT 20`,
    custParams
  );

  const products = await db.all(
    "SELECT id, name, category, price, stock as stock_qty FROM products WHERE LOWER(name) LIKE ? OR LOWER(category) LIKE ? LIMIT 20",
    [like, like]
  );

  const ordClauses = ["(LOWER(order_number) LIKE ? OR LOWER(customer_name) LIKE ? OR LOWER(delivery_address) LIKE ? OR LOWER(barangay) LIKE ?)"];
  const ordParams = [like, like, like, like];
  if (status && status !== "All") {
    ordClauses.push("status = ?");
    ordParams.push(status);
  }
  if (date) {
    ordClauses.push("date = ?");
    ordParams.push(date);
  }
  if (customerType && customerType !== "All") {
    ordClauses.push("customer_id IN (SELECT id FROM customers WHERE LOWER(customer_type) = LOWER(?))");
    ordParams.push(customerType);
  }
  const orders = await db.all(
    `SELECT id, order_number as order_no, customer_name, order_type, total_amount, payment_status, status FROM orders WHERE ${ordClauses.join(" AND ")} ORDER BY date DESC, time DESC LIMIT 20`,
    ordParams
  );

  const saleClauses = ["(LOWER(transaction_number) LIKE ? OR LOWER(customer_name) LIKE ?)"];
  const saleParams = [like, like];
  if (date) {
    saleClauses.push("date = ?");
    saleParams.push(date);
  }
  if (customerType && customerType !== "All") {
    saleClauses.push("LOWER(customer_type) = LOWER(?)");
    saleParams.push(customerType);
  }
  const rawSales = await db.all(
    `SELECT id, transaction_number as receipt_no, customer_name, total_amount, date, time, payment_status as status FROM sales WHERE ${saleClauses.join(" AND ")} ORDER BY date DESC, time DESC LIMIT 20`,
    saleParams
  );
  const sales = rawSales.map((s) => ({
    id: s.id,
    receipt_no: s.receipt_no,
    customer_name: s.customer_name,
    total_amount: s.total_amount,
    created_at: `${s.date} ${s.time}`,
    status: s.status
  }));

  const delClauses = [
    "order_type = 'Delivery'",
    "(LOWER(order_number) LIKE ? OR LOWER(customer_name) LIKE ? OR LOWER(delivery_address) LIKE ? OR LOWER(barangay) LIKE ? OR LOWER(COALESCE(assigned_personnel, '')) LIKE ?)"
  ];
  const delParams = [like, like, like, like, like];
  if (status && status !== "All") {
    delClauses.push("status = ?");
    delParams.push(status);
  }
  if (date) {
    delClauses.push("date = ?");
    delParams.push(date);
  }
  const rawDeliveries = await db.all(
    `SELECT id, order_number, customer_name, delivery_address as address, barangay, COALESCE(assigned_personnel, 'Unassigned') as assigned_personnel, status FROM orders WHERE ${delClauses.join(" AND ")} ORDER BY date DESC, time DESC LIMIT 20`,
    delParams
  );
  const deliveries = rawDeliveries.map((d) => ({
    id: d.id,
    delivery_no: `DEL-${String(d.order_number || "").replace(/^ORD-/, "")}`,
    customer_name: d.customer_name,
    address: d.address,
    barangay: d.barangay,
    assigned_personnel: d.assigned_personnel,
    status: d.status
  }));

  res.json({ customers, products, orders, sales, deliveries });
}));

app.get("/api/staff/overview", requireAuth, asyncHandler(async (_req, res) => {
  const today = new Date().toISOString().slice(0, 10);
  const todaySales = await db.get(
    "SELECT COUNT(CASE WHEN payment_status = 'Paid' THEN 1 END) as cnt, COALESCE(SUM(CASE WHEN payment_status != 'Voided' THEN amount_paid ELSE 0 END), 0) as tot FROM sales WHERE date = ?",
    [today]
  );
  const openOrdersRow = await db.get("SELECT COUNT(*) as cnt FROM orders WHERE status NOT IN ('Delivered', 'Completed', 'Cancelled')");
  const activeDeliveriesRow = await db.get("SELECT COUNT(*) as cnt FROM orders WHERE order_type = 'Delivery' AND status IN ('Pending', 'Preparing', 'Out for Delivery')");
  const unreturnedRow = await db.get("SELECT COALESCE(SUM(quantity), 0) as cnt FROM containers WHERE action_type = 'borrowed' AND status = 'Open'");
  const lowStockItems = await db.all(
    "SELECT id, name, category, unit, stock as stock_qty, min_stock as min_stock_level FROM products WHERE stock <= min_stock ORDER BY stock ASC, name ASC"
  );

  res.json({
    todaySalesTotal: Number(todaySales?.tot || 0),
    todaySalesCount: Number(todaySales?.cnt || 0),
    openOrdersCount: Number(openOrdersRow?.cnt || 0),
    activeDeliveriesCount: Number(activeDeliveriesRow?.cnt || 0),
    unreturnedContainersCount: Number(unreturnedRow?.cnt || 0),
    lowStockItems
  });
}));

app.use("/api", (err, _req, res, _next) => {
  console.error("API error:", err);
  if (res.headersSent) return;
  res.status(500).json({ error: err instanceof Error ? err.message : "Internal server error." });
});

// -------------------------------------------------------------
// Vite Dev Server Mount
// -------------------------------------------------------------
async function startServer() {
  await initDatabase();

  const distDir = path.resolve(process.cwd(), "dist");
  const distIndex = path.join(distDir, "index.html");
  if (process.env.NODE_ENV === "production" && fs.existsSync(distIndex)) {
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile(distIndex);
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);

    app.get("*", (_req, res) => {
      res.sendFile(path.resolve(process.cwd(), "index.html"));
    });
  }

  const PORT = 3000;
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Aqua Fabz Server running on port ${PORT} (driver: ${db.driver})`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start Aqua Fabz Server:", err);
  process.exit(1);
});
