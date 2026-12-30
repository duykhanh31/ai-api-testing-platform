# Swagger Petstore v3 — Software Requirements Specification (IEEE-830)

## 1. Scope & Purpose
Standard business requirements for testing **Swagger Petstore - OpenAPI 3.0** (`https://petstore3.swagger.io/api/v3/openapi.json`). Uploading this SRS demonstrates all 4 RTM outcomes simultaneously:
- **`COVERED`**: Core Pet, Store Order, and User endpoints.
- **`RULE_GAP`**: Positive order placement business invariant (`REQ-PET-006B`).
- **`MISSING_API`**: Veterinary vaccination record endpoint (`REQ-PET-010`) required by business but missing in Swagger.
- **`UNMAPPED_API`**: Auxiliary Swagger endpoints not traced to SRS requirements (e.g., `/pet/findByTags`, `/store/inventory`, `/user/createWithList`).

---

## 2. Functional & Business Requirements

### REQ-PET-001: Register New Pet in Store Catalog
- **Module:** Pet Catalog
- **Priority:** HIGH
- **Endpoint:** POST /pet
- **Statuses:** 200, 400, 422
- **Rule:** Add a new pet with required `name` and `photoUrls` list, returning the persisted pet object.

### REQ-PET-002: Update Existing Pet Details
- **Module:** Pet Catalog
- **Priority:** HIGH
- **Endpoint:** PUT /pet
- **Statuses:** 200, 400, 404, 422
- **Rule:** Update an existing pet by `id`; reject non-existent `id` with `404`.

### REQ-PET-003: Filter Pets by Lifecycle Status
- **Module:** Pet Catalog
- **Priority:** MEDIUM
- **Endpoint:** GET /pet/findByStatus
- **Statuses:** 200, 400
- **Rule:** Query pets by `status` (`available`, `pending`, `sold`).

### REQ-PET-004: Lookup Pet by Numeric ID
- **Module:** Pet Catalog
- **Priority:** HIGH
- **Endpoint:** GET /pet/{petId}
- **Statuses:** 200, 400, 404
- **Rule:** Retrieve a single pet record where returned `$.id` matches path `{petId}`.

### REQ-PET-005: Remove Pet from Catalog
- **Module:** Pet Catalog
- **Priority:** MEDIUM
- **Endpoint:** DELETE /pet/{petId}
- **Statuses:** 200, 400
- **Rule:** Delete a pet record by `{petId}`.

### REQ-PET-006: Place Pet Adoption Store Order
- **Module:** Store Orders
- **Priority:** HIGH
- **Endpoint:** POST /store/order
- **Statuses:** 200, 400, 422
- **Rule:** Place a store order linking `petId` and `quantity`.

### REQ-PET-006B: Store Order Positive Quantity & Placed Status Rule
- **Module:** Store Orders
- **Priority:** HIGH
- **Endpoint:** POST /store/order
- **Statuses:** 200
- **Rule:** Newly placed store orders MUST echo positive `$.quantity >= 1` and non-empty `$.id` in the `HTTP 200` confirmation payload.
- **CheckJSON:** {"id":"PET-ORDER-QTY-RULE","description":"Verify store order response echoes quantity >= 1 and non-empty id","category":"POSITIVE","istqbTechnique":"DECISION_TABLE","expectedStatus":200,"requestBodyOverride":{"quantity":2,"status":"placed","complete":false},"assertions":[{"type":"JSON_PATH_EXISTS","target":"$.id","description":"Order id exists"},{"type":"JSON_PATH_GTE","target":"$.quantity","expected":1,"description":"Order quantity >= 1"}]}

### REQ-PET-007: Lookup Store Order by ID
- **Module:** Store Orders
- **Priority:** MEDIUM
- **Endpoint:** GET /store/order/{orderId}
- **Statuses:** 200, 400, 404
- **Rule:** Fetch an existing store order by `{orderId}`.

### REQ-PET-008: Register Store Customer Account
- **Module:** User Management
- **Priority:** HIGH
- **Endpoint:** POST /user
- **Statuses:** 200
- **Rule:** Create a user account with `username`, `email`, and `password`.

### REQ-PET-009: Authenticate Store User Session
- **Module:** User Management
- **Priority:** MEDIUM
- **Endpoint:** GET /user/login
- **Statuses:** 200, 400
- **Rule:** Authenticate user credentials (`username`, `password`) and return session token string.

### REQ-PET-010: Record Pet Vaccination Certificate
- **Module:** Veterinary Compliance
- **Priority:** HIGH
- **Endpoint:** POST /pet/{petId}/vaccinations
- **Statuses:** 201, 404, 422
- **Rule:** Store mandatory veterinary vaccination certificate before a pet can transition to `sold` status.
