# Mami Tiffen Stall — Waiter, KOT & Billing Web App

Mobile-friendly web app for **Mami Tiffen Stall**. Built primarily for **waiters taking orders on phone browsers**, managing items needed, KOT tracking, and billing — while keeping the **Customer QR Self-Order** pages ready for future use.

## Pages
- **Home Hub**: `/`
- **Waiter Web App (Primary)**: `/waiter.html` — All tables grid, fast Swiggy/Zomato style order taking, Direct KOT option, live **Items Needed** summary across tables, KOT serve tracking, and Bills overview.
- **Counter & Table-Wise KOT View**: `/billing.html` — Grouped table cards, separate strong sounds for KOT & Bill Requests, Cleared Bills tab, and Flush Day.
- **Admin (Menu Upload, Category Order & QRs)**: `/admin.html` — Upload CSV/Excel menus, reorder categories with drag/arrows, toggle items ON/OFF live, and view table QR codes.
- **Customer QR Self-Order (Future Feature)**: `/menu.html?table=1`

## Run Locally
```bash
npm install
npm start
```
Then open `http://localhost:3000` (or `http://<your-wifi-ip>:3000` on waiter phones).
