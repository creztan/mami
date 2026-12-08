/**
 * Aqua Fabz Database Connection Settings
 * -------------------------------------
 * To connect to XAMPP MySQL / phpMyAdmin on your computer:
 * 1. Open XAMPP Control Panel and start Apache + MySQL.
 * 2. Open http://localhost/phpmyadmin and import:
 *    php_capstone/database/aqua_fabz.sql
 * 3. Change `driver` below from "sqlite" to "mysql".
 * 4. Update `mysql` settings below if your XAMPP MySQL uses a custom port, user, password, or database name.
 * 5. Save this file and run: npm run dev
 */

const dbConfig = {
  // Set to "mysql" for XAMPP phpMyAdmin on your PC.
  // (The online cloud preview automatically uses SQLite when local MySQL is unreachable.)
  driver: "mysql",

  mysql: {
    host: "127.0.0.1",
    port: 3306,
    user: "root",
    password: "",
    database: "aquafabz_db"
  }
};

export default dbConfig;
