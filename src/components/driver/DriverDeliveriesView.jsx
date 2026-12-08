import { useEffect, useMemo, useState } from "react";
import { CheckCircle2, Compass, Edit2, MapPin, Navigation, Package, Phone, Printer, RefreshCw, Route, Truck } from "lucide-react";
import { apiFetch, formatCurrency, formatDateTime } from "../../lib/api";
import { formatDistance, optimizeDeliveryRoute } from "../../lib/routeOptimizer";
import { LocationMap } from "../common/LocationMap";

const AVAILABILITY_OPTIONS = [
  { value: "Available", dotClass: "bg-emerald-500", badgeClass: "bg-emerald-50 text-emerald-700 border-emerald-200", activeBtnClass: "bg-emerald-600 text-white border-emerald-600" },
  { value: "On Delivery", dotClass: "bg-sky-500", badgeClass: "bg-sky-50 text-sky-700 border-sky-200", activeBtnClass: "bg-sky-600 text-white border-sky-600" },
  { value: "On Break", dotClass: "bg-amber-500", badgeClass: "bg-amber-50 text-amber-700 border-amber-200", activeBtnClass: "bg-amber-600 text-white border-amber-600" },
  { value: "Off Duty", dotClass: "bg-slate-400", badgeClass: "bg-slate-100 text-slate-700 border-slate-200", activeBtnClass: "bg-slate-700 text-white border-slate-700" }
];

const VEHICLE_PRESETS = [
  "Tricycle",
  "Motorcycle",
  "Multicab",
  "Pickup Truck",
  "Delivery Van",
  "Pushcart / E-Bike"
];

const DriverDeliveriesView = ({ user, onOpenDeliveryReference, onUserUpdated }) => {
  const [deliveries, setDeliveries] = useState([]);
  const [station, setStation] = useState(null);
  const [availability, setAvailability] = useState(user?.availability || "Available");
  const [savingAvailability, setSavingAvailability] = useState(false);
  const [driverCapacity, setDriverCapacity] = useState({
    vehicle_type: user?.vehicle_type || "Tricycle",
    min_load_capacity: Number(user?.min_load_capacity ?? 1),
    max_load_capacity: Number(user?.max_load_capacity ?? 10),
    current_load: 0,
    remaining_capacity: Number(user?.max_load_capacity ?? 10),
    load_status: "Empty",
    queued_trips: 0,
    queued_load: 0
  });
  const [editingCapacity, setEditingCapacity] = useState(false);
  const [capVehicleType, setCapVehicleType] = useState(user?.vehicle_type || "Tricycle");
  const [capCustomVehicle, setCapCustomVehicle] = useState(false);
  const [capMinLoad, setCapMinLoad] = useState(String(user?.min_load_capacity ?? 1));
  const [capMaxLoad, setCapMaxLoad] = useState(String(user?.max_load_capacity ?? 10));
  const [savingCapacity, setSavingCapacity] = useState(false);
  const [scopeFilter, setScopeFilter] = useState("mine");
  const [statusFilter, setStatusFilter] = useState("All");
  const [selectedDeliveryId, setSelectedDeliveryId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [collectOrder, setCollectOrder] = useState(null);
  const [collectAmount, setCollectAmount] = useState("");
  const [collectMethod, setCollectMethod] = useState("Cash");
  const [routeEnabled, setRouteEnabled] = useState(true);
  const [originDeliveryId, setOriginDeliveryId] = useState("station");
  const [routePlan, setRoutePlan] = useState(null);
  const [optimizingRoute, setOptimizingRoute] = useState(false);

  const syncDriverFromList = (driverList) => {
    const myDriver = driverList.find((d) => d.id === user?.id);
    if (!myDriver) return;
    if (myDriver.availability) {
      setAvailability(myDriver.availability);
    }
    const minCap = Number(myDriver.min_load_capacity ?? 1);
    const maxCap = Number(myDriver.max_load_capacity ?? 10);
    const curLoad = Number(myDriver.current_load ?? 0);
    setDriverCapacity({
      vehicle_type: myDriver.vehicle_type || "Tricycle",
      min_load_capacity: minCap,
      max_load_capacity: maxCap,
      current_load: curLoad,
      remaining_capacity: Number(myDriver.remaining_capacity ?? Math.max(0, maxCap - curLoad)),
      load_status: myDriver.load_status || "Empty",
      queued_trips: Number(myDriver.queued_trips || 0),
      queued_load: Number(myDriver.queued_load || 0)
    });
    if (!editingCapacity) {
      const vType = myDriver.vehicle_type || "Tricycle";
      setCapVehicleType(vType);
      setCapCustomVehicle(!VEHICLE_PRESETS.includes(vType));
      setCapMinLoad(String(minCap));
      setCapMaxLoad(String(maxCap));
    }
  };

  const loadAll = async () => {
    setLoading(true);
    setError("");
    try {
      const [delRes, stRes] = await Promise.all([
        apiFetch("/api/deliveries"),
        apiFetch("/api/station")
      ]);
      const list = Array.isArray(delRes.deliveries) ? delRes.deliveries : [];
      const driverList = Array.isArray(delRes.drivers) ? delRes.drivers : [];
      syncDriverFromList(driverList);
      setDeliveries(list);
      setStation(stRes.station || null);
      if (list.length > 0 && !selectedDeliveryId) {
        const myFirst = list.find(
          (d) => String(d.assigned_personnel || "").toLowerCase() === String(user.name || "").toLowerCase()
        );
        setSelectedDeliveryId((myFirst || list[0]).id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load deliveries.");
    } finally {
      setLoading(false);
    }
  };

  const handleAvailabilityChange = async (nextAvailability) => {
    if (nextAvailability === availability || savingAvailability) return;
    setError("");
    setSuccess("");
    setSavingAvailability(true);
    try {
      const res = await apiFetch("/api/driver/availability", {
        method: "PATCH",
        body: JSON.stringify({ availability: nextAvailability })
      });
      const updated = res.availability || nextAvailability;
      setAvailability(updated);
      if (Array.isArray(res.drivers)) syncDriverFromList(res.drivers);
      onUserUpdated?.({ ...user, availability: updated });
      setSuccess(`Availability updated to ${updated}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to update availability.");
    } finally {
      setSavingAvailability(false);
    }
  };

  const handleSaveCapacity = async (e) => {
    e.preventDefault();
    if (savingCapacity) return;
    const minVal = Math.floor(Number(capMinLoad));
    const maxVal = Math.floor(Number(capMaxLoad));
    if (!capVehicleType.trim()) {
      setError("Please enter your vehicle or transport type.");
      return;
    }
    if (!Number.isFinite(minVal) || minVal < 0) {
      setError("Minimum load must be 0 or higher.");
      return;
    }
    if (!Number.isFinite(maxVal) || maxVal < 1) {
      setError("Maximum load must be at least 1.");
      return;
    }
    if (minVal > maxVal) {
      setError("Minimum load cannot be higher than maximum load.");
      return;
    }
    setError("");
    setSuccess("");
    setSavingCapacity(true);
    try {
      const res = await apiFetch("/api/driver/capacity", {
        method: "PATCH",
        body: JSON.stringify({
          vehicle_type: capVehicleType.trim(),
          min_load_capacity: minVal,
          max_load_capacity: maxVal
        })
      });
      if (Array.isArray(res.drivers)) {
        syncDriverFromList(res.drivers);
      }
      onUserUpdated?.({
        ...user,
        vehicle_type: res.vehicle_type || capVehicleType.trim(),
        min_load_capacity: res.min_load_capacity ?? minVal,
        max_load_capacity: res.max_load_capacity ?? maxVal
      });
      setEditingCapacity(false);
      setSuccess(`Saved ${capVehicleType.trim()} load limits (Min ${minVal}, Max ${maxVal}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to save vehicle load limits.");
    } finally {
      setSavingCapacity(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const isMine = (d) =>
    String(d.assigned_personnel || "").trim().toLowerCase() === String(user?.name || "").trim().toLowerCase();

  const myDeliveriesCount = useMemo(
    () => deliveries.filter((d) => isMine(d)).length,
    [deliveries, user?.name]
  );

  const baseScopedDeliveries = useMemo(() => {
    const base = scopeFilter === "mine" ? deliveries.filter((d) => isMine(d)) : deliveries;
    return statusFilter === "All" ? base : base.filter((d) => d.status === statusFilter);
  }, [deliveries, scopeFilter, statusFilter, user?.name]);

  const openStopsInScope = useMemo(
    () =>
      baseScopedDeliveries.filter(
        (d) =>
          ["Pending", "Preparing", "Out for Delivery"].includes(d.status) &&
          Number.isFinite(Number(d.lat)) &&
          Number.isFinite(Number(d.lng))
      ),
    [baseScopedDeliveries]
  );

  const deliveredStops = useMemo(
    () =>
      deliveries.filter(
        (d) =>
          d.status === "Delivered" &&
          Number.isFinite(Number(d.lat)) &&
          Number.isFinite(Number(d.lng))
      ),
    [deliveries]
  );

  const routeOrigin = useMemo(() => {
    if (originDeliveryId !== "station") {
      const refStop = deliveries.find((d) => String(d.id) === String(originDeliveryId));
      if (refStop && Number.isFinite(Number(refStop.lat)) && Number.isFinite(Number(refStop.lng))) {
        return {
          name: `${refStop.customer_name} (${refStop.delivery_no})`,
          lat: Number(refStop.lat),
          lng: Number(refStop.lng)
        };
      }
    }
    return {
      name: station?.name || "Aqua Fabz Station",
      lat: Number(station?.lat || 10.176861),
      lng: Number(station?.lng || 122.858419)
    };
  }, [originDeliveryId, deliveries, station]);

  useEffect(() => {
    let cancelled = false;
    if (!station || openStopsInScope.length === 0) {
      setRoutePlan(null);
      return;
    }
    const localPlan = optimizeDeliveryRoute({ origin: routeOrigin, stops: openStopsInScope });
    setRoutePlan(localPlan);
    setOptimizingRoute(true);
    apiFetch("/api/deliveries/optimize-route", {
      method: "POST",
      body: JSON.stringify({
        deliveryIds: openStopsInScope.map((d) => d.id),
        originLat: routeOrigin.lat,
        originLng: routeOrigin.lng,
        originLabel: routeOrigin.name
      })
    })
      .then((res) => {
        if (!cancelled && res && Array.isArray(res.optimizedStops)) {
          setRoutePlan(res);
        }
      })
      .catch(() => {
        // Keep instant local 2-opt route when offline
      })
      .finally(() => {
        if (!cancelled) setOptimizingRoute(false);
      });
    return () => {
      cancelled = true;
    };
  }, [station, openStopsInScope, routeOrigin]);

  const stopMetaById = useMemo(() => {
    const map = new Map();
    if (routePlan?.optimizedStops) {
      routePlan.optimizedStops.forEach((s) => {
        map.set(String(s.id), s);
      });
    }
    return map;
  }, [routePlan]);

  const scopedDeliveries = useMemo(() => {
    if (!routeEnabled || stopMetaById.size === 0) {
      return baseScopedDeliveries;
    }
    const openOrdered = [];
    const others = [];
    for (const d of baseScopedDeliveries) {
      if (stopMetaById.has(String(d.id))) {
        openOrdered.push(d);
      } else {
        others.push(d);
      }
    }
    openOrdered.sort(
      (a, b) =>
        (stopMetaById.get(String(a.id))?.stepNumber || 999) -
        (stopMetaById.get(String(b.id))?.stepNumber || 999)
    );
    return [...openOrdered, ...others];
  }, [baseScopedDeliveries, routeEnabled, stopMetaById]);

  const selectedDelivery = useMemo(
    () => scopedDeliveries.find((d) => d.id === selectedDeliveryId) || scopedDeliveries[0] || null,
    [scopedDeliveries, selectedDeliveryId]
  );

  const mapPins = useMemo(() => {
    const pins = [];
    if (station) {
      pins.push({
        id: "station",
        label: station.name,
        sublabel: originDeliveryId === "station" ? "Route Starting Point" : "Station HQ",
        address: station.address,
        lat: station.lat,
        lng: station.lng,
        kind: "station"
      });
    }
    if (originDeliveryId !== "station" && routeOrigin) {
      pins.push({
        id: "route-origin",
        label: `Start: ${routeOrigin.name}`,
        sublabel: "Current Route Origin",
        address: "Current stop location",
        lat: routeOrigin.lat,
        lng: routeOrigin.lng,
        kind: "delivered"
      });
    }
    const items =
      routeEnabled && openStopsInScope.length > 0
        ? scopedDeliveries.filter((d) => stopMetaById.has(String(d.id)))
        : selectedDelivery
        ? [selectedDelivery]
        : scopedDeliveries;
    for (const d of items) {
      if (d.lat && d.lng) {
        const meta = stopMetaById.get(String(d.id));
        pins.push({
          id: `del-${d.id}`,
          label: `${d.delivery_no} · ${d.customer_name}`,
          sublabel: meta
            ? `Stop ${meta.stepNumber} (${meta.stepNumber === 1 ? `${formatDistance(meta.legDistanceKm)} from start` : `${formatDistance(meta.legDistanceKm)} from Stop ${meta.stepNumber - 1}`}) · ${d.status}`
            : `${d.status} · Assigned: ${d.assigned_personnel}`,
          address: d.address || "",
          barangay: d.barangay,
          lat: d.lat,
          lng: d.lng,
          kind: d.status === "Delivered" ? "delivered" : "pending",
          stepNumber: routeEnabled && meta ? meta.stepNumber : null
        });
      }
    }
    return pins;
  }, [station, originDeliveryId, routeOrigin, routeEnabled, openStopsInScope.length, scopedDeliveries, stopMetaById, selectedDelivery]);

  const mapRoutes = useMemo(() => {
    if (!routeEnabled || !routePlan?.polylinePoints || routePlan.polylinePoints.length < 2) {
      return [];
    }
    return [
      {
        id: "driver-optimized-route",
        points: routePlan.polylinePoints,
        color: "#0284c7",
        weight: 4,
        opacity: 0.85,
        label: `Optimized Route · ${formatDistance(routePlan.totalDistanceKm)} (~${routePlan.estimatedMinutes} min)`
      }
    ];
  }, [routeEnabled, routePlan]);

  const updateStatus = async (d, nextStatus) => {
    setError("");
    setSuccess("");
    try {
      await apiFetch(`/api/deliveries/${d.id}`, {
        method: "PUT",
        body: JSON.stringify({ status: nextStatus })
      });
      setSuccess(`Updated ${d.delivery_no} status to ${nextStatus}.`);
      const balance = Math.max(0, Number(d.order_total || 0) - Number(d.amount_paid || 0));
      if (nextStatus === "Delivered" && balance > 0) {
        setCollectOrder(d);
        setCollectAmount(String(balance));
      }
      loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to update delivery status.");
    }
  };

  const claimDelivery = async (d) => {
    setError("");
    setSuccess("");
    try {
      await apiFetch(`/api/deliveries/${d.id}`, {
        method: "PUT",
        body: JSON.stringify({ assigned_personnel: user.name })
      });
      setSuccess(`Assigned ${d.delivery_no} to ${user.name}.`);
      loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to claim delivery.");
    }
  };

  const handleCollectPayment = async (e) => {
    e.preventDefault();
    if (!collectOrder) return;
    setError("");
    try {
      await apiFetch("/api/payments", {
        method: "POST",
        body: JSON.stringify({
          order_id: collectOrder.order_id,
          amount: Number(collectAmount),
          method: collectMethod
        })
      });
      setSuccess(`Recorded payment collected for ${collectOrder.order_no}.`);
      setCollectOrder(null);
      loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to record payment.");
    }
  };

  const statusTextColor = (status) => {
    switch (status) {
      case "Delivered":
        return "text-emerald-700";
      case "Out for Delivery":
        return "text-sky-700";
      case "Preparing":
        return "text-amber-700";
      case "Cancelled":
        return "text-red-700";
      default:
        return "text-slate-700";
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">
            My Deliveries
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Hi, <span className="font-semibold text-slate-900">{user.name}</span>. Check your stops, update status, and view the map.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={loadAll}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => onOpenDeliveryReference("")}
            className="inline-flex items-center gap-2 rounded-lg bg-sky-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-sky-700"
          >
            <Printer className="h-4 w-4" />
            Print Sheet
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
          {error}
        </div>
      )}
      {success && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-800">
          {success}
        </div>
      )}

      {(() => {
        const activeMeta = AVAILABILITY_OPTIONS.find((o) => o.value === availability) || AVAILABILITY_OPTIONS[0];
        return (
          <div className="rounded-xl border border-slate-200 bg-white px-5 py-4 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <span className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold ${activeMeta.badgeClass}`}>
                <span className={`h-2 w-2 rounded-full ${activeMeta.dotClass}`} />
                {availability}
              </span>
              <div>
                <div className="text-xs font-semibold text-slate-900">My Status</div>
                <div className="text-[11px] text-slate-500">
                  Staff see this when assigning deliveries.
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {AVAILABILITY_OPTIONS.map((opt) => {
                const isActive = availability === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    disabled={savingAvailability}
                    onClick={() => handleAvailabilityChange(opt.value)}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-60 ${
                      isActive
                        ? opt.activeBtnClass
                        : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    <span className={`h-2 w-2 rounded-full ${isActive ? "bg-white" : opt.dotClass}`} />
                    {opt.value}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })()}

      {(() => {
        const curLoad = Number(driverCapacity.current_load || 0);
        const minCap = Number(driverCapacity.min_load_capacity ?? 1);
        const maxCap = Math.max(1, Number(driverCapacity.max_load_capacity ?? 10));
        const pct = Math.min(100, Math.round((curLoad / maxCap) * 100));
        const lStatus = driverCapacity.load_status || "Empty";
        const badgeClass =
          lStatus === "Over Max"
            ? "border-red-200 bg-red-50 text-red-700"
            : lStatus === "Full"
            ? "border-amber-200 bg-amber-50 text-amber-800"
            : lStatus === "Below Min"
            ? "border-amber-200 bg-amber-50 text-amber-700"
            : lStatus === "Ready"
            ? "border-emerald-200 bg-emerald-50 text-emerald-700"
            : "border-slate-200 bg-slate-100 text-slate-600";
        const barColor =
          lStatus === "Over Max"
            ? "bg-red-500"
            : lStatus === "Full"
            ? "bg-amber-500"
            : lStatus === "Below Min"
            ? "bg-amber-400"
            : lStatus === "Ready"
            ? "bg-emerald-500"
            : "bg-slate-300";
        const hint =
          lStatus === "Over Max"
            ? `Over your vehicle limit by ${curLoad - maxCap} container(s).`
            : lStatus === "Full"
            ? "Vehicle is at max capacity."
            : lStatus === "Below Min"
            ? `Below min load (${minCap}). You can claim more stops before heading out.`
            : lStatus === "Ready"
            ? `Good load — fits ${driverCapacity.remaining_capacity} more container(s).`
            : `No active load yet (Min ${minCap} · Max ${maxCap}).`;

        return (
          <div className="rounded-xl border border-slate-200 bg-white px-5 py-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-700">
                  <Truck className="h-4 w-4" />
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold text-slate-900">
                      Vehicle: {driverCapacity.vehicle_type}
                    </span>
                    <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${badgeClass}`}>
                      {lStatus}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500">{hint}</div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <div className="text-right font-mono text-xs tabular-nums">
                  <div className="font-bold text-slate-900">
                    {curLoad} / {maxCap} containers
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Min {minCap} · {driverCapacity.remaining_capacity} free
                  </div>
                  {Number(driverCapacity.queued_trips || 0) > 0 && (
                    <div className="text-[11px] font-medium text-sky-700 font-sans">
                      + {driverCapacity.queued_load} queued ({driverCapacity.queued_trips} next trip{driverCapacity.queued_trips > 1 ? "s" : ""})
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setEditingCapacity((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <Edit2 className="h-3.5 w-3.5" />
                  {editingCapacity ? "Close" : "Edit Vehicle / Load"}
                </button>
              </div>
            </div>

            <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
              <div className={`h-full transition-all ${barColor}`} style={{ width: `${pct}%` }} />
            </div>

            {editingCapacity && (
              <form
                onSubmit={handleSaveCapacity}
                className="grid grid-cols-1 sm:grid-cols-4 gap-3 border-t border-slate-100 pt-3 items-end"
              >
                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Vehicle / Transport Used
                  </label>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <select
                      value={capCustomVehicle ? "__other__" : capVehicleType}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === "__other__") {
                          setCapCustomVehicle(true);
                          setCapVehicleType("");
                        } else {
                          setCapCustomVehicle(false);
                          setCapVehicleType(val);
                        }
                      }}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                    >
                      {VEHICLE_PRESETS.map((v) => (
                        <option key={v} value={v}>
                          {v}
                        </option>
                      ))}
                      <option value="__other__">+ Other transport...</option>
                    </select>
                    {capCustomVehicle && (
                      <input
                        type="text"
                        required
                        value={capVehicleType}
                        onChange={(e) => setCapVehicleType(e.target.value)}
                        placeholder="Enter transport type"
                        className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900"
                      />
                    )}
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Min Load
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    required
                    value={capMinLoad}
                    onChange={(e) => setCapMinLoad(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono"
                  />
                </div>
                <div className="flex items-end gap-2">
                  <div className="flex-1">
                    <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                      Max Load
                    </label>
                    <input
                      type="number"
                      min="1"
                      step="1"
                      required
                      value={capMaxLoad}
                      onChange={(e) => setCapMaxLoad(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={savingCapacity}
                    className="rounded-lg bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-60"
                  >
                    {savingCapacity ? "Saving..." : "Save"}
                  </button>
                </div>
              </form>
            )}
          </div>
        );
      })()}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => setScopeFilter("mine")}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
              scopeFilter === "mine" ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900"
            }`}
          >
            Mine ({myDeliveriesCount})
          </button>
          <button
            type="button"
            onClick={() => setScopeFilter("all")}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
              scopeFilter === "all" ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900"
            }`}
          >
            All ({deliveries.length})
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setRouteEnabled((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
              routeEnabled
                ? "border-sky-600 bg-sky-600 text-white"
                : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
            }`}
          >
            <Route className="h-3.5 w-3.5" />
            {routeEnabled ? "Best Order (Nearest First)" : "Original Order"}
          </button>

          <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
            {["All", "Pending", "Preparing", "Out for Delivery", "Delivered"].map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                  statusFilter === st ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {st}
              </button>
            ))}
          </div>
        </div>
      </div>

      {routePlan?.nearestStop && openStopsInScope.length > 0 && (
        <div className="rounded-xl border border-sky-200 bg-sky-50/70 p-4 space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-sky-600 text-white">
                <Compass className="h-4 w-4" />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-bold uppercase tracking-wide text-sky-900">
                    Nearest Delivery Next
                  </span>
                  <span className="rounded-full bg-white px-2.5 py-0.5 text-[11px] font-semibold text-sky-800 border border-sky-200 font-mono tabular-nums">
                    {formatDistance(routePlan.nearestStop.distanceKm)} away · about {routePlan.nearestStop.estimatedMinutes} min
                  </span>
                  {optimizingRoute && (
                    <span className="text-[11px] text-sky-700">Updating route...</span>
                  )}
                </div>
                <p className="mt-0.5 text-sm font-semibold text-slate-900">
                  Go to Stop 1 first: {routePlan.nearestStop.customer_name} ({routePlan.nearestStop.delivery_no})
                  {routePlan.nearestStop.barangay ? ` · ${routePlan.nearestStop.barangay}` : ""}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label className="text-[11px] font-medium text-slate-600" htmlFor="driver-route-origin">
                Starting from:
              </label>
              <select
                id="driver-route-origin"
                value={originDeliveryId}
                onChange={(e) => setOriginDeliveryId(e.target.value)}
                className="rounded-lg border border-sky-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800"
              >
                <option value="station">{station?.name || "Aqua Fabz Station"}</option>
                {deliveredStops.map((ds) => (
                  <option key={ds.id} value={ds.id}>
                    After {ds.customer_name} ({ds.delivery_no})
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => {
                  setRouteEnabled(true);
                  setSelectedDeliveryId(routePlan.nearestStop.id);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700"
              >
                <Navigation className="h-3.5 w-3.5" />
                Show Nearest on Map
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
            <div className="rounded-lg border border-sky-100 bg-white px-3 py-2">
              <div className="text-[11px] text-slate-500">Full Delivery Trip</div>
              <div className="font-mono font-bold text-slate-900 tabular-nums">
                {formatDistance(routePlan.totalDistanceKm)} · ~{routePlan.estimatedMinutes} min ({routePlan.optimizedStops.length} stops)
              </div>
            </div>
            <div className="rounded-lg border border-sky-100 bg-white px-3 py-2">
              <div className="text-[11px] text-slate-500">Distance Saved</div>
              <div className="font-mono font-bold text-emerald-700 tabular-nums">
                {routePlan.distanceSavedKm >= 0.05
                  ? `Saves ${formatDistance(routePlan.distanceSavedKm)} (${routePlan.percentSaved}% shorter)`
                  : "Already the shortest route"}
              </div>
            </div>
            <div className="rounded-lg border border-sky-100 bg-white px-3 py-2">
              <div className="text-[11px] text-slate-500">Smart Tip</div>
              <div className="font-medium text-slate-800 truncate">
                {routePlan.clusters?.[0]
                  ? `${routePlan.clusters[0].count} stops in ${routePlan.clusters[0].barangay} — deliver together`
                  : `Follow stops 1 to ${routePlan.optimizedStops.length} in order`}
              </div>
            </div>
          </div>
        </div>
      )}

      {loading ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
          Loading deliveries...
        </div>
      ) : scopedDeliveries.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center space-y-3">
          <p className="text-sm font-medium text-slate-700">
            {scopeFilter === "mine"
              ? "No deliveries assigned to you yet."
              : "No deliveries found."}
          </p>
          {scopeFilter === "mine" && deliveries.length > 0 && (
            <button
              type="button"
              onClick={() => setScopeFilter("all")}
              className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100"
            >
              Show All ({deliveries.length})
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-6 space-y-3">
            {scopedDeliveries.map((d) => {
              const balance = Math.max(0, Number(d.order_total || 0) - Number(d.amount_paid || 0));
              const isSelected = selectedDelivery?.id === d.id;
              const routeMeta = stopMetaById.get(String(d.id));
              return (
                <div
                  key={d.id}
                  onClick={() => setSelectedDeliveryId(d.id)}
                  className={`cursor-pointer rounded-xl border p-5 space-y-3 transition-colors ${
                    isSelected ? "border-sky-600 bg-sky-50/30" : "border-slate-200 bg-white hover:bg-slate-50"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      {routeEnabled && routeMeta && (
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                            routeMeta.stepNumber === 1
                              ? "bg-emerald-600 text-white"
                              : "bg-slate-900 text-white"
                          }`}
                        >
                          {routeMeta.stepNumber === 1 ? "Stop 1 · Nearest" : `Stop ${routeMeta.stepNumber}`}
                        </span>
                      )}
                      <span className="font-mono font-bold text-slate-900">{d.delivery_no}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono text-slate-600">{d.order_no}</span>
                      {d.is_split_batch && (
                        <span className="rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[10px] font-semibold text-sky-700">
                          Batch {d.batch_number} of {d.total_batches} · {d.load_units}/{d.total_order_load} load
                        </span>
                      )}
                      {routeMeta && (
                        <span className="text-[11px] font-medium text-sky-700 tabular-nums">
                          {routeMeta.stepNumber === 1
                            ? `${formatDistance(routeMeta.legDistanceKm)} away (~${routeMeta.legMinutes} min)`
                            : `${formatDistance(routeMeta.legDistanceKm)} from Stop ${routeMeta.stepNumber - 1} (~${routeMeta.legMinutes} min)`}
                        </span>
                      )}
                    </div>
                    <span className={`font-semibold ${statusTextColor(d.status)}`}>
                      {d.status}
                    </span>
                  </div>

                  <div>
                    <div className="text-sm font-semibold text-slate-900">{d.customer_name}</div>
                    <div className="mt-0.5 text-xs text-slate-600">
                      {d.address} {d.barangay ? `(${d.barangay})` : ""}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
                    <span className="inline-flex items-center gap-1">
                      <Truck className="h-3.5 w-3.5 text-slate-400" />
                      {d.assigned_personnel}
                    </span>
                    <span className="inline-flex items-center gap-1 font-mono tabular-nums font-medium text-slate-700">
                      <Package className="h-3.5 w-3.5 text-slate-400" />
                      Load: {d.load_units || 0}
                    </span>
                    {d.customer_contact && (
                      <span className="inline-flex items-center gap-1 font-mono">
                        <Phone className="h-3.5 w-3.5 text-slate-400" />
                        {d.customer_contact}
                      </span>
                    )}
                    <span className="font-mono tabular-nums text-slate-500">
                      {formatDateTime(d.scheduled_datetime)}
                    </span>
                  </div>

                  {Array.isArray(d.items) && d.items.length > 0 && (
                    <div className="border-t border-slate-100 pt-2 text-xs text-slate-700 space-y-0.5">
                      {d.items.map((it) => (
                        <div key={it.id} className="flex justify-between">
                          <span>{it.quantity}× {it.product_name}</span>
                          <span className="font-mono tabular-nums">{formatCurrency(it.line_total)}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {balance > 0 && d.status !== "Cancelled" && (
                    <div className="text-xs font-semibold text-amber-700 font-mono tabular-nums">
                      Balance to Collect: {formatCurrency(balance)} ({d.payment_status})
                    </div>
                  )}
                  {d.notes && <div className="text-xs text-slate-500">Note: {d.notes}</div>}

                  <div
                    className="flex flex-wrap items-center gap-2 pt-1"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => onOpenDeliveryReference(d.share_token)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      <MapPin className="h-3.5 w-3.5 text-sky-600" />
                      Delivery Sheet
                    </button>

                    {d.assigned_personnel === "Unassigned" && d.status !== "Delivered" && d.status !== "Cancelled" && (
                      <button
                        type="button"
                        onClick={() => claimDelivery(d)}
                        className={`rounded-lg border px-3 py-1.5 text-xs font-semibold ${
                          Number(d.load_units || 0) > Number(driverCapacity.remaining_capacity || 0)
                            ? "border-red-200 bg-red-50 text-red-700 hover:bg-red-100"
                            : "border-sky-200 bg-sky-50 text-sky-700 hover:bg-sky-100"
                        }`}
                      >
                        {Number(d.load_units || 0) > Number(driverCapacity.remaining_capacity || 0)
                          ? `Over Max (${d.load_units} > ${driverCapacity.remaining_capacity} left)`
                          : "Claim Delivery"}
                      </button>
                    )}

                    {d.status === "Pending" && (
                      <button
                        type="button"
                        onClick={() => updateStatus(d, "Preparing")}
                        className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700"
                      >
                        Mark Preparing
                      </button>
                    )}

                    {d.status === "Preparing" && (
                      <button
                        type="button"
                        onClick={() => updateStatus(d, "Out for Delivery")}
                        className="rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700"
                      >
                        Out for Delivery
                      </button>
                    )}

                    {d.status === "Out for Delivery" && (
                      <button
                        type="button"
                        onClick={() => updateStatus(d, "Delivered")}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Mark Delivered
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="lg:col-span-6 lg:sticky lg:top-20 space-y-4">
            {selectedDelivery && (
              <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
                <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3">
                  <div>
                    <div className="text-[11px] font-medium text-slate-500">
                      {routeEnabled && openStopsInScope.length > 0
                        ? `Delivery Route Map — follow numbered pins 1 to ${openStopsInScope.length}`
                        : "Selected Delivery Map"}
                    </div>
                    <h2 className="font-display text-base font-bold text-slate-900">
                      {selectedDelivery.customer_name} ({selectedDelivery.delivery_no})
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-600">
                      {selectedDelivery.address}
                      {selectedDelivery.barangay ? ` · ${selectedDelivery.barangay}` : ""}
                    </p>
                  </div>
                  <span className={`text-xs font-bold ${statusTextColor(selectedDelivery.status)}`}>
                    {selectedDelivery.status}
                  </span>
                </div>

                <LocationMap
                  centerLat={selectedDelivery.lat || station?.lat || 10.176861}
                  centerLng={selectedDelivery.lng || station?.lng || 122.858419}
                  zoom={15}
                  pins={mapPins}
                  routes={mapRoutes}
                  fitToContent={routeEnabled && mapPins.length > 1}
                  selectedPinId={`del-${selectedDelivery.id}`}
                  onSelectPin={(pin) => {
                    if (String(pin.id).startsWith("del-")) {
                      setSelectedDeliveryId(String(pin.id).slice(4));
                    }
                  }}
                  heightClass="h-[380px]"
                />
              </div>
            )}
          </div>
        </div>
      )}

      {collectOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleCollectPayment}
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 space-y-4 shadow-xl"
          >
            <h3 className="text-sm font-semibold text-slate-900">
              Collect Payment — {collectOrder.order_no}
            </h3>
            <p className="text-xs text-slate-600">
              Record Cash or GCash collected from {collectOrder.customer_name}.
            </p>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Amount (₱)
              </label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                required
                value={collectAmount}
                onChange={(e) => setCollectAmount(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Payment Method
              </label>
              <select
                value={collectMethod}
                onChange={(e) => setCollectMethod(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
              >
                <option value="Cash">Cash</option>
                <option value="GCash">GCash</option>
              </select>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCollectOrder(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium"
              >
                Skip for Now
              </button>
              <button
                type="submit"
                className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white"
              >
                Save Payment
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

export { DriverDeliveriesView };
