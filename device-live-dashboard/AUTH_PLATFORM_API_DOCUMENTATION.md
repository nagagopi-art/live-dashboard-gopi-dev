# Auth Platform API Documentation

## Overview
Complete authentication and authorization platform for managing organizations, API clients, and access logging.

## Base URL
```
/api/auth-platform
```

---

## Table of Contents
1. [Organizations](#organizations)
2. [Client Authentication](#client-authentication)
3. [Access Logs](#access-logs)
4. [Authentication Flow](#authentication-flow)
5. [Error Responses](#error-responses)

---

## Organizations

### 1. Register Organization
Creates a new organization and automatically generates API client credentials.

**Endpoint:** `POST /organizations/register`

**Request Body:**
```json
{
  "org_name": "Acme Corporation",
  "email": "admin@acme.com",
  "password": "SecurePass123",
  "app_name": "Hydrophone"  // Optional, defaults to "Hydrophone"
}
```

**Success Response (201):**
```json
{
  "organization": {
    "id": 1,
    "org_name": "Acme Corporation",
    "email": "admin@acme.com",
    "is_active": true,
    "created_at": "2025-12-19T07:30:00.000Z"
  },
  "client": {
    "client_id": "client_abc123xyz789...",
    "app_name": "Hydrophone"
  },
  "message": "Organization registered successfully. Use the get profile endpoint to retrieve client secret."
}
```

**Error Responses:**
- `400` - Missing required fields
- `400` - Invalid email format
- `400` - Password validation failed (min 8 chars, uppercase, lowercase, number required)
- `409` - Email already exists
- `500` - Internal server error

---

### 2. Login Organization
Login with email or organization name and get JWT token for API access.

**Endpoint:** `POST /organizations/login`

**Request Body:**
```json
{
  "identifier": "admin@acme.com",  // Can be email OR org_name
  "password": "SecurePass123"
}
```

**Alternative Request Body:**
```json
{
  "identifier": "Acme Corporation",  // Using org_name instead of email
  "password": "SecurePass123"
}
```

**Success Response (200):**
```json
{
  "organization": {
    "id": 1,
    "org_name": "Acme Corporation",
    "email": "admin@acme.com",
    "is_active": true
  },
  "client_id": "client_abc123xyz789...",
  "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
  "expires_in": "24h",
  "token_type": "Bearer",
  "message": "Login successful. Use the token for API access."
}
```

**Error Responses:**
- `400` - Missing required fields
- `401` - Invalid credentials
- `403` - Organization is inactive
- `500` - Internal server error

---

### 3. Get Organization Profile
Get organization and client details including client secret.

**Endpoint:** `GET /organizations/profile`

**Headers:**
```
Authorization: Bearer <jwt_token>
```

**Success Response (200):**
```json
{
  "organization": {
    "id": 1,
    "org_name": "Acme Corporation",
    "email": "admin@acme.com",
    "is_active": true,
    "created_at": "2025-12-19T07:30:00.000Z",
    "updated_at": "2025-12-19T07:30:00.000Z"
  },
  "client": {
    "client_id": "client_abc123xyz789...",
    "client_secret": "secret_xyz789...",  // Actual client secret (decrypted from AES)
    "app_name": "Hydrophone",
    "is_active": true,
    "created_at": "2025-12-19T07:30:00.000Z",
    "updated_at": "2025-12-19T07:30:00.000Z"
  }
}
```

**Error Responses:**
- `401` - Missing or invalid token
- `403` - Organization is inactive
- `500` - Internal server error

---

### 4. Update Organization Profile
Update organization name and email.

**Endpoint:** `PUT /organizations/profile`

**Headers:**
```
Authorization: Bearer <jwt_token>
```

**Request Body:**
```json
{
  "org_name": "Acme Corp Updated",
  "email": "newemail@acme.com"
}
```

**Success Response (200):**
```json
{
  "organization": {
    "id": 1,
    "org_name": "Acme Corp Updated",
    "email": "newemail@acme.com",
    "is_active": true,
    "updated_at": "2025-12-19T08:00:00.000Z"
  },
  "message": "Profile updated successfully"
}
```

**Error Responses:**
- `400` - Missing required fields
- `400` - Invalid email format
- `401` - Missing or invalid token
- `409` - Email already in use by another organization
- `500` - Internal server error

---

### 5. Update Organization Password
Change organization password.

**Endpoint:** `PUT /organizations/password`

**Headers:**
```
Authorization: Bearer <jwt_token>
```

**Request Body:**
```json
{
  "current_password": "SecurePass123",
  "new_password": "NewSecurePass456"
}
```

**Success Response (200):**
```json
{
  "message": "Password updated successfully"
}
```

**Error Responses:**
- `400` - Missing required fields
- `400` - Password validation failed
- `401` - Current password is incorrect
- `401` - Missing or invalid token
- `500` - Internal server error

---

### 6. Update Organization Status
Activate or deactivate an organization (admin function).

**Endpoint:** `PUT /organizations/:id/status`

**Headers:**
```
Authorization: Bearer <jwt_token>
```

**Request Body:**
```json
{
  "is_active": false
}
```

**Success Response (200):**
```json
{
  "organization": {
    "id": 1,
    "org_name": "Acme Corporation",
    "email": "admin@acme.com",
    "is_active": false,
    "updated_at": "2025-12-19T08:30:00.000Z"
  },
  "message": "Organization deactivated successfully"
}
```

**Error Responses:**
- `400` - Missing or invalid is_active field
- `401` - Missing or invalid token
- `404` - Organization not found
- `500` - Internal server error

---

## Client Authentication

### 1. Generate JWT Token (Client Credentials)
Generate JWT token using client credentials.

**Endpoint:** `POST /client/generateToken`

**Request Body:**
```json
{
  "client_id": "client_abc123xyz789...",
  "client_secret": "secret_def456uvw012..."
}
```

**Success Response (200):**
```json
{
  "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
  "expires_in": "24h",
  "token_type": "Bearer"
}
```

**Error Responses:**
- `400` - Missing required fields
- `401` - Invalid client credentials
- `403` - Client or organization is inactive
- `500` - Internal server error

---

### 2. Get Client Details
Get API client information.

**Endpoint:** `GET /client`

**Headers:**
```
Authorization: Bearer <jwt_token>
```

**Success Response (200):**
```json
{
  "client": {
    "client_id": "client_abc123xyz789...",
    "app_name": "Hydrophone",
    "is_active": true,
    "created_at": "2025-12-19T07:30:00.000Z",
    "updated_at": "2025-12-19T07:30:00.000Z"
  }
}
```

**Error Responses:**
- `401` - Missing or invalid token
- `500` - Internal server error

---

### 3. Update Client App Name
Update the application name for the client.

**Endpoint:** `PUT /client`

**Headers:**
```
Authorization: Bearer <jwt_token>
```

**Request Body:**
```json
{
  "app_name": "MyCustomApp"
}
```

**Success Response (200):**
```json
{
  "client": {
    "client_id": "client_abc123xyz789...",
    "app_name": "MyCustomApp",
    "updated_at": "2025-12-19T09:00:00.000Z"
  },
  "message": "App name updated successfully"
}
```

**Error Responses:**
- `400` - Missing app_name field
- `401` - Missing or invalid token
- `500` - Internal server error

---

### 4. Regenerate Client Secret
Generate a new client secret (requires password confirmation).

**Endpoint:** `POST /client/regenerate-secret`

**Headers:**
```
Authorization: Bearer <jwt_token>
```

**Request Body:**
```json
{
  "password": "SecurePass123"
}
```

**Success Response (200):**
```json
{
  "client_id": "client_abc123xyz789...",
  "client_secret": "secret_new789xyz456...",
  "message": "Client secret regenerated successfully. Please save it securely, it will not be shown again."
}
```

**Error Responses:**
- `400` - Missing password field
- `401` - Invalid password
- `401` - Missing or invalid token
- `500` - Internal server error

---

## Access Logs

### 1. Get Access Logs
Retrieve API access logs for the organization.

**Endpoint:** `GET /logs`

**Headers:**
```
Authorization: Bearer <jwt_token>
```

**Query Parameters:**
- `start_date` (optional) - Filter logs from this date (ISO 8601 format)
- `end_date` (optional) - Filter logs until this date (ISO 8601 format)
- `limit` (optional) - Number of records to return (default: 100)
- `offset` (optional) - Number of records to skip (default: 0)

**Example Request:**
```
GET /logs?start_date=2025-12-01&end_date=2025-12-19&limit=50&offset=0
```

**Success Response (200):**
```json
{
  "logs": [
    {
      "id": 1,
      "org_id": 1,
      "client_id": "client_abc123xyz789...",
      "method": "GET",
      "endpoint": "/api/auth-platform/organizations/profile",
      "response_status": 200,
      "created_at": "2025-12-19T09:15:00.000Z"
    },
    {
      "id": 2,
      "org_id": 1,
      "client_id": "client_abc123xyz789...",
      "method": "PUT",
      "endpoint": "/api/auth-platform/client",
      "response_status": 200,
      "created_at": "2025-12-19T09:20:00.000Z"
    }
  ],
  "count": 2,
  "limit": 50,
  "offset": 0
}
```

**Error Responses:**
- `401` - Missing or invalid token
- `500` - Internal server error

---

### 2. Get Access Statistics
Get aggregated statistics for API usage.

**Endpoint:** `GET /logs/stats`

**Headers:**
```
Authorization: Bearer <jwt_token>
```

**Query Parameters:**
- `start_date` (optional) - Filter stats from this date (ISO 8601 format)
- `end_date` (optional) - Filter stats until this date (ISO 8601 format)

**Example Request:**
```
GET /logs/stats?start_date=2025-12-01&end_date=2025-12-19
```

**Success Response (200):**
```json
{
  "stats": {
    "total_requests": 150,
    "successful_requests": 142,
    "failed_requests": 8,
    "unique_endpoints": 12,
    "active_days": 15,
    "success_rate": "94.67%"
  }
}
```

**Error Responses:**
- `401` - Missing or invalid token
- `500` - Internal server error

---

## Authentication Flow

### Complete Authentication Flow

```
┌─────────────────────────────────────────────────────────────┐
│ Step 1: Register Organization                               │
│ POST /organizations/register                                │
│ Returns: org_info + client_id + client_secret              │
└─────────────────────────────────────────────────────────────┘
                            ↓
┌─────────────────────────────────────────────────────────────┐
│ Step 2: Login (Get JWT Token)                               │
│ POST /organizations/login                                   │
│ Body: { identifier: "email or org_name", password: "..." } │
│ Returns: org_info + client_id + JWT token (ready to use)  │
└─────────────────────────────────────────────────────────────┘
                            ↓
┌─────────────────────────────────────────────────────────────┐
│ Step 3: Use JWT for All Protected Endpoints                │
│ Header: Authorization: Bearer <jwt_token>                   │
│ All other endpoints now work with the JWT token            │
└─────────────────────────────────────────────────────────────┘
```

### Alternative: Use Client Credentials (Optional)
If you prefer to use client_id + client_secret instead of login:

```bash
POST /client/generateToken
Body: { client_id: "...", client_secret: "..." }
Returns: JWT token
```

---

## Error Responses

### Standard Error Format
All errors follow this format:

```json
{
  "error": "Error message describing what went wrong"
}
```

### Common HTTP Status Codes

| Status Code | Meaning |
|------------|---------|
| `200` | Success |
| `201` | Created successfully |
| `400` | Bad Request - Invalid input |
| `401` | Unauthorized - Invalid or missing credentials |
| `403` | Forbidden - Account inactive or insufficient permissions |
| `404` | Not Found - Resource doesn't exist |
| `409` | Conflict - Resource already exists |
| `500` | Internal Server Error |

---

## Security Notes

1. **Password Requirements:**
   - Minimum 8 characters
   - At least one uppercase letter
   - At least one lowercase letter
   - At least one number

2. **Client Secret:**
   - Only shown once during registration or regeneration
   - Stored as a hash in the database
   - Cannot be retrieved, only regenerated

3. **JWT Token:**
   - Valid for 24 hours (configurable via `JWT_EXPIRY` env variable)
   - Must be included in Authorization header for protected endpoints
   - Format: `Bearer <token>`

4. **API Access Logging:**
   - All authenticated API calls are automatically logged
   - Logs include: org_id, client_id, method, endpoint, status, timestamp

5. **Environment Variables:**
   - `JWT_SECRET` - Secret key for JWT signing (default provided, change in production)
   - `JWT_EXPIRY` - Token expiration time (default: 24h)

---

## Database Schema

### Tables

**auth_platform.organizations**
- `id` - Serial primary key
- `org_name` - Organization name (VARCHAR 255)
- `email` - Unique email (VARCHAR 255)
- `password_hash` - Hashed password (TEXT)
- `is_active` - Active status (BOOLEAN, default: true)
- `created_at` - Creation timestamp
- `updated_at` - Last update timestamp

**auth_platform.api_clients**
- `id` - Serial primary key
- `org_id` - Foreign key to organizations (CASCADE delete)
- `app_name` - Application name (VARCHAR, default: 'Hydrophone')
- `client_id` - Unique client identifier (VARCHAR)
- `client_secret_hash` - Hashed client secret (TEXT)
- `is_active` - Active status (BOOLEAN, default: true)
- `created_at` - Creation timestamp
- `updated_at` - Last update timestamp

**auth_platform.api_access_logs**
- `id` - BigSerial primary key
- `org_id` - Organization ID (INT)
- `client_id` - Client ID (VARCHAR 100)
- `method` - HTTP method (VARCHAR 10)
- `endpoint` - API endpoint (TEXT)
- `response_status` - HTTP status code (INT)
- `created_at` - Log timestamp

---

## Support

For issues or questions, please contact your system administrator or refer to the main project documentation.
