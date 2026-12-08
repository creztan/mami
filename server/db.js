import "dotenv/config";
import { AsyncLocalStorage } from "node:async_hooks";
import Database from "better-sqlite3";
import mysql from "mysql2/promise";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import dbConfig from "./db.config.js";

const rawDriver = String(process.env.DB_DRIVER || dbConfig.driver || "sqlite").trim().toLowerCase();
let DB_DRIVER = rawDriver === "mysql" ? "mysql" : "sqlite";
const isCloudPreview = Boolean(process.env.K_SERVICE || process.env.K_REVISION);

const dataDir = path.resolve(process.cwd(), "data");
function ensureDataDir() {
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }
}
if (DB_DRIVER === "sqlite") {
  ensureDataDir();
}

const dbPath = path.join(dataDir, "aqua_fabz.db");

const STATION_INFO = {
  id: "set_station_main",
  name: "Aqua Fabz Water Refilling Station",
  tagline: "Pure, Safe, and Affordable Water for Every Binalbagan Household",
  branch_name: "Main Station & Bottling Facility",
  address: "Crossing Pag Asa, Brgy. Enclaro, Binalbagan, Negros Occidental",
  barangay: "Brgy. Enclaro",
  city: "Binalbagan",
  province: "Negros Occidental",
  contact: "0917-555-0148",
  contact_number: "0917-555-0148",
  email: "aquafabz.refilling@gmail.com",
  business_permit_no: "BP-2026-BIN-0849",
  doh_accreditation_no: "DOH-WRS-R6-2026-0042",
  currency_symbol: "₱",
  default_delivery_fee: 15.00,
  default_container_deposit: 200.00,
  tax_rate_percent: 0.00,
  water_source_description: "Deep Well with Multi-Stage 16-Stage Reverse Osmosis & UV Sterilization",
  lat: 10.176861,
  lng: 122.858419
};

function generateId(prefix = "id") {
  return `${prefix}_${crypto.randomBytes(6).toString("hex")}`;
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

function verifyPassword(password, stored) {
  if (!stored || !stored.includes(":")) return false;
  const [salt, key] = stored.split(":");
  if (!salt || !key) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(key, "hex");
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

const txStorage = new AsyncLocalStorage();
let sqliteDb = null;
let mysqlPool = null;
let sqliteTxQueue = Promise.resolve();

function sanitizeParams(params) {
  return params.map((v) => (v === undefined ? null : v));
}

function openSqliteDatabase() {
  if (sqliteDb) return sqliteDb;
  ensureDataDir();
  try {
    sqliteDb = new Database(dbPath);
    sqliteDb.pragma("journal_mode = WAL");
    sqliteDb.pragma("foreign_keys = ON");
  } catch (err) {
    console.error("Database error or corruption detected, recreating DB...", err);
    try {
      if (sqliteDb) sqliteDb.close();
    } catch {}
    try {
      fs.unlinkSync(dbPath);
      if (fs.existsSync(`${dbPath}-wal`)) fs.unlinkSync(`${dbPath}-wal`);
      if (fs.existsSync(`${dbPath}-shm`)) fs.unlinkSync(`${dbPath}-shm`);
    } catch {}
    sqliteDb = new Database(dbPath);
    sqliteDb.pragma("journal_mode = WAL");
    sqliteDb.pragma("foreign_keys = ON");
  }
  return sqliteDb;
}

function getMysqlPool() {
  if (mysqlPool) return mysqlPool;
  mysqlPool = mysql.createPool({
    host: process.env.DB_HOST || dbConfig.mysql?.host || "127.0.0.1",
    port: Number(process.env.DB_PORT || dbConfig.mysql?.port || 3306),
    user: process.env.DB_USER || dbConfig.mysql?.user || "root",
    password: process.env.DB_PASSWORD ?? dbConfig.mysql?.password ?? "",
    database: process.env.DB_NAME || dbConfig.mysql?.database || "aquafabz_db",
    waitForConnections: true,
    connectionLimit: 10,
    connectTimeout: 3000,
    decimalNumbers: true,
    charset: "utf8mb4"
  });
  return mysqlPool;
}

const db = {
  get driver() {
    return DB_DRIVER;
  },
  async get(sql, params = []) {
    const clean = sanitizeParams(params);
    if (DB_DRIVER === "mysql") {
      const conn = txStorage.getStore() || getMysqlPool();
      const [rows] = await conn.execute(sql, clean);
      return rows[0];
    }
    return openSqliteDatabase().prepare(sql).get(...clean);
  },
  async all(sql, params = []) {
    const clean = sanitizeParams(params);
    if (DB_DRIVER === "mysql") {
      const conn = txStorage.getStore() || getMysqlPool();
      const [rows] = await conn.execute(sql, clean);
      return rows;
    }
    return openSqliteDatabase().prepare(sql).all(...clean);
  },
  async run(sql, params = []) {
    const clean = sanitizeParams(params);
    if (DB_DRIVER === "mysql") {
      const conn = txStorage.getStore() || getMysqlPool();
      const [res] = await conn.execute(sql, clean);
      return { changes: res.affectedRows || 0, lastInsertRowid: res.insertId || 0 };
    }
    return openSqliteDatabase().prepare(sql).run(...clean);
  },
  async exec(sql) {
    if (DB_DRIVER === "mysql") {
      const conn = txStorage.getStore() || getMysqlPool();
      await conn.query(sql);
      return;
    }
    openSqliteDatabase().exec(sql);
  },
  async upsertMeta(key, value) {
    if (DB_DRIVER === "mysql") {
      await db.run(
        "INSERT INTO app_meta (meta_key, meta_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE meta_value = VALUES(meta_value)",
        [key, String(value)]
      );
      return;
    }
    await db.run(
      "INSERT OR REPLACE INTO app_meta (meta_key, meta_value) VALUES (?, ?)",
      [key, String(value)]
    );
  },
  async transaction(fn) {
    if (DB_DRIVER === "mysql") {
      const existingConn = txStorage.getStore();
      if (existingConn) {
        return await fn();
      }
      const conn = await getMysqlPool().getConnection();
      await conn.beginTransaction();
      try {
        const result = await txStorage.run(conn, () => fn());
        await conn.commit();
        return result;
      } catch (err) {
        await conn.rollback();
        throw err;
      } finally {
        conn.release();
      }
    }

    if (txStorage.getStore() === "sqlite-tx") {
      return await fn();
    }
    const runTx = async () => {
      const sqlite = openSqliteDatabase();
      sqlite.exec("BEGIN IMMEDIATE");
      try {
        const result = await txStorage.run("sqlite-tx", () => fn());
        sqlite.exec("COMMIT");
        return result;
      } catch (err) {
        try {
          sqlite.exec("ROLLBACK");
        } catch {}
        throw err;
      }
    };
    const next = sqliteTxQueue.then(runTx, runTx);
    sqliteTxQueue = next.catch(() => {});
    return next;
  },
  prepare(sql) {
    return {
      get: (...params) => db.get(sql, params),
      all: (...params) => db.all(sql, params),
      run: (...params) => db.run(sql, params)
    };
  }
};

async function logActivity(userId, username, userRole, actionType, description, category = "System") {
  const now = new Date().toISOString();
  await db.run(
    `INSERT INTO activity_logs (id, timestamp, user_id, user_name, user_role, action, details, category)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      generateId("act"),
      now,
      String(userId || "system"),
      username || "System",
      userRole || "Administrator",
      actionType,
      description,
      category
    ]
  );
}

const DDL_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS users (
    id VARCHAR(64) PRIMARY KEY,
    customer_id VARCHAR(64) DEFAULT NULL,
    name VARCHAR(150) NOT NULL,
    username VARCHAR(100) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    role VARCHAR(30) NOT NULL CHECK(role IN ('Administrator', 'Staff', 'Driver')),
    email VARCHAR(150) DEFAULT NULL,
    phone VARCHAR(50) DEFAULT NULL,
    availability VARCHAR(30) NOT NULL DEFAULT 'Available',
    vehicle_type VARCHAR(100) NOT NULL DEFAULT 'Tricycle',
    min_load_capacity INT NOT NULL DEFAULT 1,
    max_load_capacity INT NOT NULL DEFAULT 10,
    status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'inactive')),
    avatar TEXT DEFAULT NULL,
    last_login VARCHAR(64) DEFAULT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token VARCHAR(128) PRIMARY KEY,
    user_id VARCHAR(64) NOT NULL,
    created_at VARCHAR(64) NOT NULL,
    expires_at VARCHAR(64) NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS password_reset_requests (
    id VARCHAR(64) PRIMARY KEY,
    user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    username VARCHAR(100) NOT NULL,
    requester_name VARCHAR(150) NOT NULL,
    note TEXT DEFAULT NULL,
    status VARCHAR(30) NOT NULL DEFAULT 'Pending',
    resolved_by VARCHAR(150) DEFAULT NULL,
    resolved_at VARCHAR(64) DEFAULT NULL,
    created_at VARCHAR(64) NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS app_meta (
    meta_key VARCHAR(64) PRIMARY KEY,
    meta_value TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS settings (
    id VARCHAR(50) PRIMARY KEY,
    station_name VARCHAR(150) NOT NULL,
    tagline VARCHAR(255) NOT NULL,
    branch_name VARCHAR(150) NOT NULL,
    address VARCHAR(255) NOT NULL,
    barangay VARCHAR(100) NOT NULL,
    city VARCHAR(100) NOT NULL,
    province VARCHAR(100) NOT NULL,
    coordinates_json TEXT NOT NULL,
    contact_number VARCHAR(100) NOT NULL,
    email VARCHAR(150) NOT NULL,
    business_permit_no VARCHAR(100) NOT NULL,
    doh_accreditation_no VARCHAR(100) NOT NULL,
    currency_symbol VARCHAR(10) NOT NULL DEFAULT '₱',
    default_delivery_fee DECIMAL(10,2) NOT NULL DEFAULT 15.00,
    default_container_deposit DECIMAL(10,2) NOT NULL DEFAULT 200.00,
    tax_rate_percent DECIMAL(5,2) NOT NULL DEFAULT 0.00,
    water_source_description TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS compliance_logs (
    id VARCHAR(64) PRIMARY KEY,
    date VARCHAR(30) NOT NULL,
    log_type VARCHAR(50) NOT NULL,
    parameter_name VARCHAR(200) NOT NULL,
    recorded_value VARCHAR(200) NOT NULL,
    inspector_or_staff VARCHAR(150) NOT NULL,
    status VARCHAR(30) NOT NULL,
    notes TEXT DEFAULT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS products (
    id VARCHAR(64) PRIMARY KEY,
    code VARCHAR(64) NOT NULL UNIQUE,
    name VARCHAR(150) NOT NULL,
    category VARCHAR(50) NOT NULL,
    price DECIMAL(10,2) NOT NULL CHECK(price > 0),
    cost DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    stock INT NOT NULL DEFAULT 0 CHECK(stock >= 0),
    min_stock INT NOT NULL DEFAULT 0 CHECK(min_stock >= 0),
    unit VARCHAR(30) NOT NULL,
    is_water TINYINT(1) NOT NULL DEFAULT 0,
    description TEXT NOT NULL,
    requires_container_swap TINYINT(1) NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS customers (
    id VARCHAR(64) PRIMARY KEY,
    name VARCHAR(150) NOT NULL,
    contact_number VARCHAR(50) NOT NULL,
    email VARCHAR(150) DEFAULT NULL,
    customer_type VARCHAR(50) NOT NULL CHECK(customer_type IN ('walk-in', 'regular', 'reseller')),
    primary_address VARCHAR(255) NOT NULL,
    barangay VARCHAR(100) NOT NULL,
    city VARCHAR(100) DEFAULT 'Binalbagan',
    coordinates_json TEXT DEFAULT NULL,
    delivery_notes TEXT DEFAULT NULL,
    containers_held INT NOT NULL DEFAULT 0,
    total_orders INT NOT NULL DEFAULT 0,
    total_spent DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    registered_date VARCHAR(30) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'inactive')),
    additional_locations_json TEXT DEFAULT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS orders (
    id VARCHAR(64) PRIMARY KEY,
    order_number VARCHAR(64) NOT NULL UNIQUE,
    date VARCHAR(30) NOT NULL,
    time VARCHAR(30) NOT NULL,
    customer_id VARCHAR(64) DEFAULT NULL REFERENCES customers(id),
    customer_name VARCHAR(150) NOT NULL,
    customer_phone VARCHAR(50) NOT NULL,
    delivery_address VARCHAR(255) NOT NULL,
    barangay VARCHAR(100) NOT NULL,
    coordinates_json TEXT NOT NULL,
    delivery_notes TEXT DEFAULT NULL,
    subtotal DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    delivery_fee DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    total_amount DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    payment_method VARCHAR(30) NOT NULL,
    payment_status VARCHAR(30) NOT NULL CHECK(payment_status IN ('Unpaid', 'Partial', 'Paid')),
    order_type VARCHAR(30) NOT NULL CHECK(order_type IN ('Pickup', 'Delivery')),
    status VARCHAR(40) NOT NULL CHECK(status IN ('Pending', 'Preparing', 'Out for Delivery', 'Delivered', 'Completed', 'Cancelled')),
    assigned_personnel VARCHAR(150) DEFAULT NULL,
    delivery_vehicle VARCHAR(100) DEFAULT NULL,
    requested_schedule VARCHAR(100) NOT NULL,
    estimated_delivery_time VARCHAR(50) DEFAULT NULL,
    delivered_at VARCHAR(64) DEFAULT NULL,
    containers_to_return_count INT NOT NULL DEFAULT 0,
    containers_returned_count INT DEFAULT NULL,
    share_token VARCHAR(64) DEFAULT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS order_items (
    id VARCHAR(64) PRIMARY KEY,
    order_id VARCHAR(64) NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    product_id VARCHAR(64) NOT NULL REFERENCES products(id),
    product_name VARCHAR(150) NOT NULL,
    quantity INT NOT NULL DEFAULT 1 CHECK(quantity > 0),
    unit_price DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    unit VARCHAR(30) NOT NULL,
    is_water TINYINT(1) NOT NULL DEFAULT 0,
    requires_container_swap TINYINT(1) NOT NULL DEFAULT 0,
    total DECIMAL(10,2) NOT NULL DEFAULT 0.00
  )`,
  `CREATE TABLE IF NOT EXISTS delivery_batches (
    id VARCHAR(64) PRIMARY KEY,
    order_id VARCHAR(64) NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    batch_number INT NOT NULL DEFAULT 1,
    total_batches INT NOT NULL DEFAULT 1,
    batch_load_units INT NOT NULL DEFAULT 1,
    assigned_personnel VARCHAR(150) DEFAULT NULL,
    delivery_vehicle VARCHAR(100) DEFAULT NULL,
    requested_schedule VARCHAR(100) NOT NULL,
    status VARCHAR(40) NOT NULL DEFAULT 'Pending',
    delivery_notes TEXT DEFAULT NULL,
    delivered_at VARCHAR(64) DEFAULT NULL,
    share_token VARCHAR(64) DEFAULT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sales (
    id VARCHAR(64) PRIMARY KEY,
    transaction_number VARCHAR(64) NOT NULL UNIQUE,
    date VARCHAR(30) NOT NULL,
    time VARCHAR(30) NOT NULL,
    customer_id VARCHAR(64) DEFAULT NULL REFERENCES customers(id),
    customer_name VARCHAR(150) NOT NULL,
    customer_type VARCHAR(50) DEFAULT NULL,
    order_type VARCHAR(30) NOT NULL DEFAULT 'Walk-in',
    subtotal DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    discount DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    delivery_fee DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    container_deposit DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    total_amount DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    amount_paid DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    change_amount DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    payment_method VARCHAR(30) NOT NULL DEFAULT 'Cash',
    payment_status VARCHAR(30) NOT NULL DEFAULT 'Paid',
    staff_name VARCHAR(150) NOT NULL,
    is_vending_machine_consolidated TINYINT(1) NOT NULL DEFAULT 0,
    vending_machine_id VARCHAR(64) DEFAULT NULL,
    notes TEXT DEFAULT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sale_items (
    id VARCHAR(64) PRIMARY KEY,
    sale_id VARCHAR(64) NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
    product_id VARCHAR(64) NOT NULL REFERENCES products(id),
    product_name VARCHAR(150) NOT NULL,
    quantity INT NOT NULL DEFAULT 1 CHECK(quantity > 0),
    unit_price DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    unit VARCHAR(30) NOT NULL,
    is_water TINYINT(1) NOT NULL DEFAULT 0,
    requires_container_swap TINYINT(1) NOT NULL DEFAULT 0,
    total DECIMAL(10,2) NOT NULL DEFAULT 0.00
  )`,
  `CREATE TABLE IF NOT EXISTS containers (
    id VARCHAR(64) PRIMARY KEY,
    date VARCHAR(64) NOT NULL,
    customer_id VARCHAR(64) DEFAULT NULL REFERENCES customers(id),
    customer_name VARCHAR(150) NOT NULL,
    container_type VARCHAR(60) NOT NULL,
    action_type VARCHAR(30) NOT NULL,
    quantity INT NOT NULL DEFAULT 1,
    deposit_amount DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    refund_amount DECIMAL(10,2) DEFAULT NULL,
    status VARCHAR(30) NOT NULL,
    notes TEXT DEFAULT NULL,
    staff_name VARCHAR(150) NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS stock_movements (
    id VARCHAR(64) PRIMARY KEY,
    date VARCHAR(64) NOT NULL,
    product_id VARCHAR(64) NOT NULL REFERENCES products(id),
    product_name VARCHAR(150) NOT NULL,
    movement_type VARCHAR(30) NOT NULL,
    quantity INT NOT NULL DEFAULT 0,
    previous_stock INT NOT NULL DEFAULT 0,
    new_stock INT NOT NULL DEFAULT 0,
    reference_no VARCHAR(100) DEFAULT NULL,
    supplier_or_party VARCHAR(150) DEFAULT NULL,
    staff_name VARCHAR(150) NOT NULL,
    notes TEXT DEFAULT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS vending_machines (
    id VARCHAR(64) PRIMARY KEY,
    code VARCHAR(64) NOT NULL UNIQUE,
    name VARCHAR(150) NOT NULL,
    location_name VARCHAR(200) NOT NULL,
    barangay VARCHAR(100) NOT NULL,
    coordinates_json TEXT NOT NULL,
    water_capacity_liters INT NOT NULL DEFAULT 500,
    current_water_level_liters INT NOT NULL DEFAULT 500,
    coin_capacity DECIMAL(10,2) NOT NULL DEFAULT 5000.00,
    current_coin_total DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    price_per_liter DECIMAL(10,2) NOT NULL DEFAULT 2.00,
    total_lifetime_sales DECIMAL(12,2) NOT NULL DEFAULT 0.00,
    status VARCHAR(30) NOT NULL DEFAULT 'operational',
    last_serviced VARCHAR(30) NOT NULL,
    last_collection_date VARCHAR(30) NOT NULL,
    notes TEXT DEFAULT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS vending_sales (
    id VARCHAR(64) PRIMARY KEY,
    machine_id VARCHAR(64) NOT NULL REFERENCES vending_machines(id),
    machine_name VARCHAR(150) NOT NULL,
    date VARCHAR(30) NOT NULL,
    coins_collected DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    water_dispensed_liters INT NOT NULL DEFAULT 0,
    meter_reading_start INT DEFAULT NULL,
    meter_reading_end INT DEFAULT NULL,
    water_refilled_liters INT DEFAULT NULL,
    recorded_by VARCHAR(150) NOT NULL,
    notes TEXT DEFAULT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS activity_logs (
    id VARCHAR(64) PRIMARY KEY,
    timestamp VARCHAR(64) NOT NULL,
    user_id VARCHAR(64) NOT NULL,
    user_name VARCHAR(150) NOT NULL,
    user_role VARCHAR(30) NOT NULL,
    action VARCHAR(150) NOT NULL,
    details TEXT NOT NULL,
    category VARCHAR(30) NOT NULL
  )`
];

let initPromise = null;

async function runInitDatabase() {
  if (DB_DRIVER === "mysql") {
    const targetHost = String(process.env.DB_HOST || dbConfig.mysql?.host || "127.0.0.1").trim().toLowerCase();
    const targetPort = Number(process.env.DB_PORT || dbConfig.mysql?.port || 3306);
    const isLocalHost = targetHost === "127.0.0.1" || targetHost === "localhost";
    try {
      await getMysqlPool().query("SELECT 1");
    } catch (err) {
      const isConnRefused =
        err?.code === "ECONNREFUSED" ||
        err?.code === "ETIMEDOUT" ||
        err?.errno === -4078 ||
        String(err?.message || "").includes("ECONNREFUSED");
      if ((isCloudPreview && isLocalHost) || (isLocalHost && isConnRefused && process.env.DB_REQUIRE_MYSQL !== "true")) {
        console.warn(
          `[Aqua Fabz] MySQL (${targetHost}:${targetPort}) is not running (${err?.code || "ECONNREFUSED"}). Using built-in SQLite (data/aqua_fabz.db). Start MySQL in XAMPP Control Panel if you want phpMyAdmin/MySQL.`
        );
        if (mysqlPool) {
          await mysqlPool.end().catch(() => {});
          mysqlPool = null;
        }
        DB_DRIVER = "sqlite";
        ensureDataDir();
      } else {
        throw err;
      }
    }
  }

  for (const ddl of DDL_STATEMENTS) {
    await db.exec(ddl);
  }

  if (DB_DRIVER === "mysql") {
    const coordCol = await db.get("SHOW COLUMNS FROM customers LIKE 'coordinates_json'");
    if (coordCol && String(coordCol.Null).toUpperCase() === "NO") {
      await db.exec("ALTER TABLE customers MODIFY coordinates_json TEXT DEFAULT NULL");
    }
    const availCol = await db.get("SHOW COLUMNS FROM users LIKE 'availability'");
    if (!availCol) {
      await db.exec("ALTER TABLE users ADD COLUMN availability VARCHAR(30) NOT NULL DEFAULT 'Available' AFTER phone");
    }
    const vehicleCol = await db.get("SHOW COLUMNS FROM users LIKE 'vehicle_type'");
    if (!vehicleCol) {
      await db.exec("ALTER TABLE users ADD COLUMN vehicle_type VARCHAR(100) NOT NULL DEFAULT 'Tricycle' AFTER availability");
    }
    const minCapCol = await db.get("SHOW COLUMNS FROM users LIKE 'min_load_capacity'");
    if (!minCapCol) {
      await db.exec("ALTER TABLE users ADD COLUMN min_load_capacity INT NOT NULL DEFAULT 1 AFTER vehicle_type");
    }
    const maxCapCol = await db.get("SHOW COLUMNS FROM users LIKE 'max_load_capacity'");
    if (!maxCapCol) {
      await db.exec("ALTER TABLE users ADD COLUMN max_load_capacity INT NOT NULL DEFAULT 10 AFTER min_load_capacity");
    }
    const shareTokenCol = await db.get("SHOW COLUMNS FROM orders LIKE 'share_token'");
    if (!shareTokenCol) {
      await db.exec("ALTER TABLE orders ADD COLUMN share_token VARCHAR(64) DEFAULT NULL");
    }
  } else {
    const sqlite = openSqliteDatabase();
    const tableInfo = sqlite.prepare("PRAGMA table_info(customers)").all();
    const coordCol = tableInfo.find((c) => c.name === "coordinates_json");
    if (coordCol && coordCol.notnull === 1) {
      sqlite.pragma("foreign_keys = OFF");
      try {
        sqlite.transaction(() => {
          sqlite.exec(`
            DROP TABLE IF EXISTS customers_temp;
            CREATE TABLE customers_temp AS SELECT * FROM customers;
            DROP TABLE customers;
            CREATE TABLE customers (
              id VARCHAR(64) PRIMARY KEY,
              name VARCHAR(150) NOT NULL,
              contact_number VARCHAR(50) NOT NULL,
              email VARCHAR(150) DEFAULT NULL,
              customer_type VARCHAR(50) NOT NULL CHECK(customer_type IN ('walk-in', 'regular', 'reseller')),
              primary_address VARCHAR(255) NOT NULL,
              barangay VARCHAR(100) NOT NULL,
              city VARCHAR(100) DEFAULT 'Binalbagan',
              coordinates_json TEXT DEFAULT NULL,
              delivery_notes TEXT DEFAULT NULL,
              containers_held INT NOT NULL DEFAULT 0,
              total_orders INT NOT NULL DEFAULT 0,
              total_spent DECIMAL(10,2) NOT NULL DEFAULT 0.00,
              registered_date VARCHAR(30) NOT NULL,
              status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'inactive')),
              additional_locations_json TEXT DEFAULT NULL
            );
            INSERT INTO customers (
              id, name, contact_number, email, customer_type, primary_address, barangay, city,
              coordinates_json, delivery_notes, containers_held, total_orders, total_spent,
              registered_date, status, additional_locations_json
            )
            SELECT
              id, name, contact_number, email, customer_type, primary_address, barangay, city,
              coordinates_json, delivery_notes, containers_held, total_orders, total_spent,
              registered_date, status, additional_locations_json
            FROM customers_temp;
            DROP TABLE customers_temp;
          `);
        })();
      } finally {
        sqlite.pragma("foreign_keys = ON");
      }
    }
    const usersTable = sqlite.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='users'").get();
    if (usersTable?.sql && !usersTable.sql.includes("'Driver'")) {
      sqlite.pragma("foreign_keys = OFF");
      try {
        sqlite.transaction(() => {
          sqlite.exec(`
            DROP TABLE IF EXISTS users_temp;
            CREATE TABLE users_temp AS SELECT * FROM users;
            DROP TABLE users;
            CREATE TABLE users (
              id VARCHAR(64) PRIMARY KEY,
              customer_id VARCHAR(64) DEFAULT NULL,
              name VARCHAR(150) NOT NULL,
              username VARCHAR(100) NOT NULL UNIQUE,
              password_hash VARCHAR(255) NOT NULL,
              role VARCHAR(30) NOT NULL CHECK(role IN ('Administrator', 'Staff', 'Driver')),
              email VARCHAR(150) DEFAULT NULL,
              phone VARCHAR(50) DEFAULT NULL,
              status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'inactive')),
              avatar TEXT DEFAULT NULL,
              last_login VARCHAR(64) DEFAULT NULL
            );
            INSERT INTO users (
              id, customer_id, name, username, password_hash, role,
              email, phone, status, avatar, last_login
            )
            SELECT
              id, customer_id, name, username, password_hash, role,
              email, phone, status, avatar, last_login
            FROM users_temp;
            DROP TABLE users_temp;
          `);
        })();
      } finally {
        sqlite.pragma("foreign_keys = ON");
      }
    }
    const userCols = sqlite.prepare("PRAGMA table_info(users)").all();
    if (!userCols.some((c) => c.name === "availability")) {
      sqlite.exec("ALTER TABLE users ADD COLUMN availability VARCHAR(30) NOT NULL DEFAULT 'Available'");
    }
    if (!userCols.some((c) => c.name === "vehicle_type")) {
      sqlite.exec("ALTER TABLE users ADD COLUMN vehicle_type VARCHAR(100) NOT NULL DEFAULT 'Tricycle'");
    }
    if (!userCols.some((c) => c.name === "min_load_capacity")) {
      sqlite.exec("ALTER TABLE users ADD COLUMN min_load_capacity INTEGER NOT NULL DEFAULT 1");
    }
    if (!userCols.some((c) => c.name === "max_load_capacity")) {
      sqlite.exec("ALTER TABLE users ADD COLUMN max_load_capacity INTEGER NOT NULL DEFAULT 10");
    }
    const orderCols = sqlite.prepare("PRAGMA table_info(orders)").all();
    if (!orderCols.some((c) => c.name === "share_token")) {
      sqlite.exec("ALTER TABLE orders ADD COLUMN share_token VARCHAR(64) DEFAULT NULL");
    }
  }

  const pinsCleared = await db.get("SELECT meta_value FROM app_meta WHERE meta_key = 'pins_cleared_v1'");
  if (!pinsCleared) {
    await db.upsertMeta("pins_cleared_v1", "1");
  }

  const stationMigrated = await db.get("SELECT meta_value FROM app_meta WHERE meta_key = 'station_enclaro_v1'");
  if (!stationMigrated) {
    const existingSetting = await db.get("SELECT id, address FROM settings WHERE id = 'set_station_main'");
    if (existingSetting && (!existingSetting.address || /rizal st|poblacion/i.test(existingSetting.address))) {
      await db.run(
        `UPDATE settings
         SET address = ?, barangay = ?, city = ?, province = ?, coordinates_json = ?
         WHERE id = 'set_station_main'`,
        [
          STATION_INFO.address,
          STATION_INFO.barangay,
          STATION_INFO.city,
          STATION_INFO.province,
          JSON.stringify({ lat: STATION_INFO.lat, lng: STATION_INFO.lng })
        ]
      );
    }
    await db.upsertMeta("station_enclaro_v1", "1");
  }

  const ordersMissingToken = await db.all(
    "SELECT id FROM orders WHERE share_token IS NULL OR TRIM(share_token) = ''"
  );
  for (const row of ordersMissingToken) {
    await db.run("UPDATE orders SET share_token = ? WHERE id = ?", [
      crypto.randomBytes(12).toString("hex"),
      row.id
    ]);
  }
}

function initDatabase() {
  if (!initPromise) {
    initPromise = runInitDatabase().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

export {
  STATION_INFO,
  db,
  generateId,
  hashPassword,
  initDatabase,
  logActivity,
  verifyPassword
};
