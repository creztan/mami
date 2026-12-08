-- Aqua Fabz Water Refilling Station Management System
-- MySQL Schema (Structure Only — No Embedded/Seed Data)
-- Database: aquafabz_db

CREATE DATABASE IF NOT EXISTS aquafabz_db CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE aquafabz_db;

-- 1. Activity Logs
CREATE TABLE IF NOT EXISTS activity_logs (
  id VARCHAR(64) NOT NULL PRIMARY KEY,
  timestamp VARCHAR(64) NOT NULL,
  user_id VARCHAR(64) NOT NULL,
  user_name VARCHAR(150) NOT NULL,
  user_role VARCHAR(30) NOT NULL,
  action VARCHAR(150) NOT NULL,
  details TEXT NOT NULL,
  category VARCHAR(30) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. App Meta
CREATE TABLE IF NOT EXISTS app_meta (
  meta_key VARCHAR(64) NOT NULL PRIMARY KEY,
  meta_value TEXT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Settings
CREATE TABLE IF NOT EXISTS settings (
  id VARCHAR(50) NOT NULL PRIMARY KEY,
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. Compliance Logs
CREATE TABLE IF NOT EXISTS compliance_logs (
  id VARCHAR(64) NOT NULL PRIMARY KEY,
  date VARCHAR(30) NOT NULL,
  log_type VARCHAR(50) NOT NULL,
  parameter_name VARCHAR(200) NOT NULL,
  recorded_value VARCHAR(200) NOT NULL,
  inspector_or_staff VARCHAR(150) NOT NULL,
  status VARCHAR(30) NOT NULL,
  notes TEXT DEFAULT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. Users
CREATE TABLE IF NOT EXISTS users (
  id VARCHAR(64) NOT NULL PRIMARY KEY,
  customer_id VARCHAR(64) DEFAULT NULL,
  name VARCHAR(150) NOT NULL,
  username VARCHAR(100) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  role VARCHAR(30) NOT NULL,
  email VARCHAR(150) DEFAULT NULL,
  phone VARCHAR(50) DEFAULT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'active',
  avatar TEXT DEFAULT NULL,
  last_login VARCHAR(64) DEFAULT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5b. Sessions (Authentication Tokens)
CREATE TABLE IF NOT EXISTS sessions (
  token VARCHAR(128) NOT NULL PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL,
  created_at VARCHAR(64) NOT NULL,
  expires_at VARCHAR(64) NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. Products
CREATE TABLE IF NOT EXISTS products (
  id VARCHAR(64) NOT NULL PRIMARY KEY,
  code VARCHAR(64) NOT NULL UNIQUE,
  name VARCHAR(150) NOT NULL,
  category VARCHAR(50) NOT NULL,
  price DECIMAL(10,2) NOT NULL,
  cost DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  stock INT NOT NULL DEFAULT 0,
  min_stock INT NOT NULL DEFAULT 0,
  unit VARCHAR(30) NOT NULL,
  is_water TINYINT(1) NOT NULL DEFAULT 0,
  description TEXT NOT NULL,
  requires_container_swap TINYINT(1) NOT NULL DEFAULT 0
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 7. Customers
CREATE TABLE IF NOT EXISTS customers (
  id VARCHAR(64) NOT NULL PRIMARY KEY,
  name VARCHAR(150) NOT NULL,
  contact_number VARCHAR(50) NOT NULL,
  email VARCHAR(150) DEFAULT NULL,
  customer_type VARCHAR(50) NOT NULL,
  primary_address VARCHAR(255) NOT NULL,
  barangay VARCHAR(100) NOT NULL,
  city VARCHAR(100) DEFAULT 'Binalbagan',
  coordinates_json TEXT DEFAULT NULL,
  delivery_notes TEXT DEFAULT NULL,
  containers_held INT NOT NULL DEFAULT 0,
  total_orders INT NOT NULL DEFAULT 0,
  total_spent DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  registered_date VARCHAR(30) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'active',
  additional_locations_json TEXT DEFAULT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 8. Orders
CREATE TABLE IF NOT EXISTS orders (
  id VARCHAR(64) NOT NULL PRIMARY KEY,
  order_number VARCHAR(64) NOT NULL UNIQUE,
  date VARCHAR(30) NOT NULL,
  time VARCHAR(30) NOT NULL,
  customer_id VARCHAR(64) DEFAULT NULL,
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
  payment_status VARCHAR(30) NOT NULL,
  order_type VARCHAR(30) NOT NULL,
  status VARCHAR(40) NOT NULL,
  assigned_personnel VARCHAR(150) DEFAULT NULL,
  delivery_vehicle VARCHAR(100) DEFAULT NULL,
  requested_schedule VARCHAR(100) NOT NULL,
  estimated_delivery_time VARCHAR(50) DEFAULT NULL,
  delivered_at VARCHAR(64) DEFAULT NULL,
  containers_to_return_count INT NOT NULL DEFAULT 0,
  containers_returned_count INT DEFAULT NULL,
  FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 9. Order Items
CREATE TABLE IF NOT EXISTS order_items (
  id VARCHAR(64) NOT NULL PRIMARY KEY,
  order_id VARCHAR(64) NOT NULL,
  product_id VARCHAR(64) NOT NULL,
  product_name VARCHAR(150) NOT NULL,
  quantity INT NOT NULL DEFAULT 1,
  unit_price DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  unit VARCHAR(30) NOT NULL,
  is_water TINYINT(1) NOT NULL DEFAULT 0,
  requires_container_swap TINYINT(1) NOT NULL DEFAULT 0,
  total DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
  FOREIGN KEY (product_id) REFERENCES products(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 10. Vending Machines
CREATE TABLE IF NOT EXISTS vending_machines (
  id VARCHAR(64) NOT NULL PRIMARY KEY,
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 11. Sales
CREATE TABLE IF NOT EXISTS sales (
  id VARCHAR(64) NOT NULL PRIMARY KEY,
  transaction_number VARCHAR(64) NOT NULL UNIQUE,
  date VARCHAR(30) NOT NULL,
  time VARCHAR(30) NOT NULL,
  customer_id VARCHAR(64) DEFAULT NULL,
  customer_name VARCHAR(150) NOT NULL,
  customer_type VARCHAR(50) DEFAULT NULL,
  order_type VARCHAR(30) NOT NULL,
  subtotal DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  discount DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  delivery_fee DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  container_deposit DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  total_amount DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  amount_paid DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  change_amount DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  payment_method VARCHAR(30) NOT NULL,
  payment_status VARCHAR(30) NOT NULL,
  staff_name VARCHAR(150) NOT NULL,
  is_vending_machine_consolidated TINYINT(1) NOT NULL DEFAULT 0,
  vending_machine_id VARCHAR(64) DEFAULT NULL,
  notes TEXT DEFAULT NULL,
  FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL,
  FOREIGN KEY (vending_machine_id) REFERENCES vending_machines(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 12. Sale Items
CREATE TABLE IF NOT EXISTS sale_items (
  id VARCHAR(64) NOT NULL PRIMARY KEY,
  sale_id VARCHAR(64) NOT NULL,
  product_id VARCHAR(64) NOT NULL,
  product_name VARCHAR(150) NOT NULL,
  quantity INT NOT NULL DEFAULT 1,
  unit_price DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  unit VARCHAR(30) NOT NULL,
  is_water TINYINT(1) NOT NULL DEFAULT 0,
  requires_container_swap TINYINT(1) NOT NULL DEFAULT 0,
  total DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  FOREIGN KEY (sale_id) REFERENCES sales(id) ON DELETE CASCADE,
  FOREIGN KEY (product_id) REFERENCES products(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 13. Containers
CREATE TABLE IF NOT EXISTS containers (
  id VARCHAR(64) NOT NULL PRIMARY KEY,
  date VARCHAR(64) NOT NULL,
  customer_id VARCHAR(64) DEFAULT NULL,
  customer_name VARCHAR(150) NOT NULL,
  container_type VARCHAR(60) NOT NULL,
  action_type VARCHAR(30) NOT NULL,
  quantity INT NOT NULL DEFAULT 1,
  deposit_amount DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  refund_amount DECIMAL(10,2) DEFAULT NULL,
  status VARCHAR(30) NOT NULL,
  notes TEXT DEFAULT NULL,
  staff_name VARCHAR(150) NOT NULL,
  FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 14. Stock Movements
CREATE TABLE IF NOT EXISTS stock_movements (
  id VARCHAR(64) NOT NULL PRIMARY KEY,
  date VARCHAR(64) NOT NULL,
  product_id VARCHAR(64) NOT NULL,
  product_name VARCHAR(150) NOT NULL,
  movement_type VARCHAR(30) NOT NULL,
  quantity INT NOT NULL DEFAULT 0,
  previous_stock INT NOT NULL DEFAULT 0,
  new_stock INT NOT NULL DEFAULT 0,
  reference_no VARCHAR(100) DEFAULT NULL,
  supplier_or_party VARCHAR(150) DEFAULT NULL,
  staff_name VARCHAR(150) NOT NULL,
  notes TEXT DEFAULT NULL,
  FOREIGN KEY (product_id) REFERENCES products(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 15. Vending Sales
CREATE TABLE IF NOT EXISTS vending_sales (
  id VARCHAR(64) NOT NULL PRIMARY KEY,
  machine_id VARCHAR(64) NOT NULL,
  machine_name VARCHAR(150) NOT NULL,
  date VARCHAR(30) NOT NULL,
  coins_collected DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  water_dispensed_liters INT NOT NULL DEFAULT 0,
  meter_reading_start INT DEFAULT NULL,
  meter_reading_end INT DEFAULT NULL,
  water_refilled_liters INT DEFAULT NULL,
  recorded_by VARCHAR(150) NOT NULL,
  notes TEXT DEFAULT NULL,
  FOREIGN KEY (machine_id) REFERENCES vending_machines(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
