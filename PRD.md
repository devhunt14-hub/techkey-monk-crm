# Product Requirements Document (PRD)
## Techkey Monk — Client Management & Employee Workspace

**Version:** 1.0  
**Reference Brand:** [Techkey Monk](https://www.techkeymonk.com/)  
**Status:** Implemented (Local SQLite + SSE Real-Time Sync + Firebase RTDB Mirror)

---

## 1. Product Overview

Techkey Monk Workspace is a role-based, real-time operations platform uniting **Admin Management**, **Employee Operations**, **Client Project Tracking**, **GPS Geofenced Attendance & Buffer Deduction Rules**, and **Quotation-to-Invoice Billing** into three separate, dedicated web portals:

- **Sign-In Gateway:** `/`
- **Admin Dashboard:** `/admin`
- **Employee Workspace:** `/employee`
- **Client Portal:** `/client`

---

## 2. Brand & Design System

Matched directly to [https://www.techkeymonk.com/](https://www.techkeymonk.com/):
- **Primary Typeface:** `Figtree` (Google Fonts)
- **Color Palette:**
  - Primary Dark: `#121620`
  - Secondary Dark: `#1E2433`
  - Coral Red Accent: `#F33A3A` (Hover: `#D92929`)
  - Soft Canvas Accents: `#EAEECB`, `#F4F6E9`
  - Light Surface & Cards: `#F2F4F7`, `#FFFFFF`
- **UI Patterns:** Pill buttons, status badges, responsive sidebar + sticky topbar, live sync indicator, notification bell dropdown, and reusable modal workflows.

---

## 3. User Roles & Access Control (RBAC)

| Role | Portal Route | Access Scope |
| :--- | :--- | :--- |
| **ADMIN** | `/admin` | Full system access across Services, Employees, Clients, Tasks, Projects & Completion Logs, Attendance, Geofence, Buffer Rules, Quotations, and Invoices. |
| **EMPLOYEE** | `/employee` | Personal profile, assigned clients, assigned tasks (accept/reject/progress/submit), project completion log publishing, GPS geofenced punch-in/out & live timer, attendance & buffer deduction rules. |
| **CLIENT** | `/client` | Strictly isolated view of own projects, completion percentages, live links, completion log timelines, quotations (view/accept/reject/download), and invoices (view/download). |

---

## 4. Functional Modules

### 4.1 Authentication & Security
- `scrypt` password hashing with per-user random salt.
- HMAC-SHA256 signed `HttpOnly` session cookies (`tkm_token`) + Bearer token support.
- AES-256-GCM encryption for sensitive employee PII (`aadhaar_enc`, `pan_enc`, `salary_enc`), decrypted only for authorized Admin views and masked on Employee self-view.
- Route-level role enforcement (`requireAuth`, `requireRole(...)`) and client-side portal guards (`bootRolePage`).

### 4.2 Admin Dashboard (`/admin`)
Sidebar navigation ordered as:
1. **Dashboard** — Live KPIs: Total Employees, Total Clients, Active Projects, Completed Projects, Pending Tasks, Today Attendance, Total Work Hours, Pending Quotations, Generated Invoices.
2. **Services** — Simplified Services catalog (Service Name only, `+ Add Service`, `×` remove) powering dropdown slicers across Employees, Clients, and Projects.
3. **Employees** — Full CRUD (`+ Add Employee`, `Edit`, `Delete`), auto-generated `TKM-EMP-XXXX` IDs, **Department (Service Slicer)** multi-select dropdown, encrypted PII (Aadhaar, PAN, Salary), Blood Group, and social icon links (**LinkedIn**, **Instagram**, **Facebook**, **Threads**).
4. **Clients** — Full CRUD (`+ Onboard Client`, `Assign`, `Edit`, `Delete`), auto-generated `TKM-CL-XXXX` IDs, Client Phone Number, Client Mail Address, Office/Mailing Address, **Service Slicer** multi-select dropdown, **Assign Client to Employee**, and a `<select>` service filter dropdown.
5. **Tasks** — Full CRUD (`+ Assign Task`, `Edit`, `Transfer`, `Cancel`, `Delete`). Only Admin can transfer tasks between employees, recording `task_history` and notifying both employees.
6. **Projects & Logs** — Full CRUD on Projects (`+ Assign New Project`, `Edit`, `Delete`) and Completion Logs (`Logs` modal: add, edit, delete completion logs).
7. **Attendance & Geofence** —
   - **Office Geofence Settings:** Latitude, Longitude, Permitted Radius (meters).
   - **Buffer Timings Configuration:** Shift Start Time, Shift End Time, Punch-In Buffer Time (mins), Punch-Out Buffer Time (mins), Daily Break / Buffer Time (mins).
   - **Buffer Time & Salary Deduction Rules:** Full CRUD (`+ Add Buffer Rule`, `Edit`, `Delete`) supporting multiple rules across `Punch-In Late`, `Punch-Out Early`, `Break Overrun`, and `Custom` with Fixed INR or Percentage (`%`) salary deductions.
   - **Employee Attendance & Working Hours** log table.
8. **Quotation & Invoices** —
   - **Quotations:** Full CRUD (`+ Create Quotation`, `Edit`, `Send`, `Approve → Pro Forma`, `Delete`), automatic Subtotal, GST (`%`), Discount, and Grand Total calculation, plus **PDF** and **DOCX** downloads.
   - **Invoices:** Full CRUD (`+ Create Invoice`, `Edit`, `Convert → Final`, `Delete`), automatic Pro Forma → Final Tax Invoice workflow, payment status tracking, and **PDF** and **DOCX** downloads.

### 4.3 Employee Workspace (`/employee`)
- **Dashboard & Timer:** GPS geofenced Punch-In / Punch-Out (Haversine distance verification against Admin office coordinates & radius), live shift timer, active shift & buffer timings banner, task/hour/salary KPIs, and **My Assigned Clients** table.
- **My Tasks:** Accept or reject assigned tasks, update progress (`0–100%`), submit work links and completion notes.
- **Project Completion Logs:** Publish completion logs (`Work Completed`, `Status`, `Completion Date`, `Project Link`, `Overall Completion %`, `Work Description`, `Additional Notes`) that immediately sync to the Client Portal and Admin Dashboard.
- **Attendance & Salary:** Monthly summary, active **Buffer Time & Salary Deduction Rules**, and daily attendance history.
- **My Profile:** Read-only profile with masked Aadhaar/PAN and clickable social icon links.

### 4.4 Client Portal (`/client`)
- **Projects & Completion Logs:** Displays Client Name, Client ID, project cards with completion progress bar, assigned team member, start & expected completion dates, live project links, and chronological completion log timeline.
- **Quotations:** View quotations, download **PDF / DOCX**, and **Accept** or **Reject** sent quotations.
- **Invoices:** View Pro Forma and Final Tax Invoices, payment status, and download **PDF / DOCX**.

---

## 5. Real-Time Architecture & Database

- **Primary Database:** Embedded SQLite (`node:sqlite`, WAL mode) at `data/techkeymonk.db`.
- **Real-Time Transport:** Server-Sent Events (`/api/events`) with `Cache-Control: no-cache, no-transform` and `X-Accel-Buffering: no`, automatic reconnect catch-up, and form-safe UI refresh (defers re-renders while a user is typing in a form).
- **Notifications:** Role-scoped notification bell with unread count badge and `Mark all read`.
- **Firebase Realtime Database Mirror:** Configured in `server/firebase.js` for `https://techkey-monk-default-rtdb.asia-southeast1.firebasedatabase.app` (`/tkm_workspace/snapshot.json`). Note: requires `FIREBASE_DATABASE_SECRET` / `FIREBASE_AUTH_TOKEN` or updated RTDB security rules in Firebase Console to clear `401 Permission denied`.

---

## 6. Project Structure

```text
Techkey Monk/
├── package.json
├── PRD.md
├── server/
│   ├── index.js
│   ├── config.js
│   ├── db.js
│   ├── security.js
│   ├── events.js
│   ├── firebase.js
│   ├── documents.js
│   └── routes/
│       ├── auth.js
│       ├── admin.js
│       ├── employee.js
│       ├── client.js
│       ├── billing.js
│       └── notifications.js
└── public/
    ├── index.html
    ├── admin.html
    ├── employee.html
    ├── client.html
    ├── css/app.css
    └── js/
        ├── api.js
        ├── admin.js
        ├── employee.js
        └── client.js
```
