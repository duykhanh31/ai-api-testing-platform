# Commerce Contract V2.2 / V2.3 — Software Requirements Specification (IEEE-830)

## 1. Scope & Purpose
Authoritative business requirements for the **Commerce Contract** service (`V2.2.0` baseline and `V2.3.0` target in `demo-regression-servers.mjs`). Use this file in Tab 1 (**SRS ↔ Swagger Mapping**) to test all 4 RTM classifications (`COVERED`, `RULE_GAP`, `MISSING_API`, and `UNMAPPED_API` on `/health`, `/unstable`, `/ping`).

---

## 2. Functional & Business Requirements

### REQ-COM-001: Create Shipment Delivery Request
- **Module:** Logistics
- **Priority:** HIGH
- **Endpoint:** POST /shipments
- **Statuses:** 201, 422
- **Rule:** Create a shipment with non-empty destination `address.city` (and mandatory `address.postalCode` in V2.3), returning `{ "ok": true }`.

### REQ-COM-002: Pack Box with Bounded Item Quantities
- **Module:** Warehouse
- **Priority:** HIGH
- **Endpoint:** POST /boxes
- **Statuses:** 201, 422
- **Rule:** Create a box with at least one item; each item `quantity` must respect declared integer bounds (`1..10` in V2.2, tightened to `1..5` in V2.3).

### REQ-COM-002B: Safe Cross-Version Box Packing Threshold (`quantity = 5`)
- **Module:** Warehouse
- **Priority:** HIGH
- **Endpoint:** POST /boxes
- **Statuses:** 201
- **Rule:** Standard 5-unit warehouse carton (`items[0].quantity = 5`) MUST be accepted with `HTTP 201` and response marker `$.ok === true` across both V2.2 and V2.3.
- **CheckJSON:** {"id":"BOX-SAFE-BOUND-5","description":"Verify 5-unit standard carton passes with HTTP 201 and ok=true","category":"BOUNDARY","istqbTechnique":"BVA","expectedStatus":201,"requestBodyOverride":{"items":[{"quantity":5}]},"assertions":[{"type":"JSON_PATH_EQUALS","target":"$.ok","expected":true,"description":"Response marker ok must equal true"}]}

### REQ-COM-003: Provision Customer Account
- **Module:** Identity
- **Priority:** HIGH
- **Endpoint:** POST /accounts
- **Statuses:** 201, 422
- **Rule:** Create a customer account returning integer `accountId` (`phone` required in V2.3).

### REQ-COM-004: Lookup Account by ID
- **Module:** Identity
- **Priority:** MEDIUM
- **Endpoint:** GET /accounts/{accountId}
- **Statuses:** 200
- **Rule:** Retrieve an existing account record by integer `accountId` and return matching `$.accountId`.

### REQ-COM-005: Read User Profile Summary
- **Module:** Identity
- **Priority:** MEDIUM
- **Endpoint:** GET /profile
- **Statuses:** 200, 202
- **Rule:** Return current user profile display attribute (`name` with `200` in V2.2, `label` with `202` in V2.3).

### REQ-COM-006: Cancel Shipment Before Dispatch
- **Module:** Logistics
- **Priority:** MEDIUM
- **Endpoint:** POST /shipments/{shipmentId}/cancel
- **Statuses:** 200, 404, 409
- **Rule:** Allow warehouse operators to cancel an undispatched shipment before carrier pickup.
