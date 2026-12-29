# Commerce Contract V2.2 / V2.3 — Software Requirements Specification

### REQ-COM-001: Create Shipment Delivery Request
- **Module:** Logistics
- **Priority:** HIGH
- **Endpoint:** POST /shipments
- **Statuses:** 201, 422
- **Rule:** Create a shipment with non-empty destination `address.city` (and `address.postalCode` in V2.3).

### REQ-COM-002: Pack Box with Bounded Item Quantities
- **Module:** Warehouse
- **Priority:** HIGH
- **Endpoint:** POST /boxes
- **Statuses:** 201, 422
- **Rule:** Create a box with at least one item; each item `quantity` must respect declared integer bounds (`1..10` in V2.2, `1..5` in V2.3).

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
- **Rule:** Retrieve an existing account record by integer `accountId`.

### REQ-COM-005: Read User Profile Summary
- **Module:** Identity
- **Priority:** MEDIUM
- **Endpoint:** GET /profile
- **Statuses:** 200, 202
- **Rule:** Return current user profile display attribute (`name` in V2.2, `label` with `202` in V2.3).

### REQ-COM-006: Cancel Shipment Before Dispatch
- **Module:** Logistics
- **Priority:** LOW
- **Endpoint:** POST /shipments/{shipmentId}/cancel
- **Statuses:** 200, 404, 409
- **Rule:** Allow warehouse operators to cancel an undispatched shipment.
