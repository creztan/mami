# Aqua Fabz Water Refilling Station Management System

## Quick Start

1. Copy `.env.example` to `.env` if you want custom settings (or set `VITE_GOOGLE_MAPS_API_KEY`).
2. Install dependencies (first time only):
   ```bash
   npm install
   ```
3. Run the app:
   ```bash
   npm run dev
   ```
4. Open `http://localhost:3000`.

> **Database note:** `server/db.config.js` supports MySQL (XAMPP / phpMyAdmin). If local MySQL is not running, the server automatically falls back to the built-in SQLite database at `data/aqua_fabz.db`.

---

## Project Folder Map

```
├── server.js                      # App entry point (runs server/app.js)
├── server/                        # Backend API & Database
│   ├── app.js                     # Express API routes & Vite dev server
│   ├── db.js                      # Database tables, migrations & SQLite/MySQL handler
│   └── db.config.js               # MySQL / SQLite connection settings
│
├── src/                           # Frontend React App
│   ├── main.jsx                   # React root mount & Google Maps auth check
│   ├── App.jsx                    # Navigation, role routing & layout
│   ├── index.css                  # Tailwind CSS & print layout rules
│   │
│   ├── lib/                       # Shared Utilities
│   │   ├── api.js                 # API client, CSV export & currency/date helpers
│   │   ├── binalbaganPlaces.js    # Binalbagan address & barangay search helpers
│   │   └── routeOptimizer.js      # Delivery route distance & stop order optimizer
│   │
│   └── components/
│       ├── pages/                 # Public, Auth & Shared Portals
│       │   ├── LandingPage.jsx
│       │   ├── LoginView.jsx
│       │   ├── AccountSettingsView.jsx
│       │   └── DeliveryReferencePortal.jsx
│       │
│       ├── common/                # Shared Components (Maps & Receipts)
│       │   ├── LocationMap.jsx
│       │   ├── BinalbaganPlaceSearch.jsx
│       │   └── ReceiptModal.jsx
│       │
│       ├── admin/                 # Administrator Screens
│       │   ├── AdminDashboard.jsx
│       │   ├── SalesMonitoring.jsx
│       │   ├── DeliveryAreasMap.jsx
│       │   ├── ProductsManagement.jsx
│       │   ├── VendingMachinesManagement.jsx
│       │   ├── StaffManagement.jsx
│       │   ├── ReportsView.jsx
│       │   └── ActivityLogsView.jsx
│       │
│       ├── staff/                 # Staff Operations Screens & Modals
│       │   ├── StaffOverview.jsx
│       │   ├── SalesPOS.jsx
│       │   ├── VendingSalesView.jsx
│       │   ├── OrdersPaymentsView.jsx
│       │   ├── DeliveriesTrackingView.jsx
│       │   ├── CustomersView.jsx
│       │   ├── LocationMappingView.jsx
│       │   ├── ContainersView.jsx
│       │   ├── InventoryView.jsx
│       │   ├── SearchRecordsView.jsx
│       │   ├── QuickCustomerModal.jsx
│       │   └── QuickLocationPinModal.jsx
│       │
│       └── driver/                # Driver Screens
│           └── DriverDeliveriesView.jsx
│
├── data/                          # SQLite database files (auto-created)
├── php_capstone/                  # Legacy PHP reference & MySQL SQL dump
├── scripts/                       # Lint helper script
├── index.html
└── package.json
```
