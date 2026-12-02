# API Endpoint Documentation: /client/generateToken

## Generate JWT Token (Client Credentials)

Generate a JWT token using client credentials for API authentication.

### Endpoint
```
POST /api/auth-platform/client/generateToken
```

### Request Body
```json
{
  "client_id": "client_abc123xyz789...",
  "client_secret": "secret_def456uvw012..."
}
```

### Success Response (200)
```json
{
  "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
  "expires_in": "24h",
  "token_type": "Bearer"
}
```

### Error Responses
- `400` - Missing required fields (client_id or client_secret)
- `401` - Invalid client credentials
- `403` - Client or organization is inactive
- `500` - Internal server error

### Authentication
This endpoint does not require JWT authentication - it generates the JWT token.

### Usage Example
```bash
curl -X POST http://localhost:3000/api/auth-platform/client/generateToken \
  -H "Content-Type: application/json" \
  -d '{
    "client_id": "client_abc123xyz789...",
    "client_secret": "secret_def456uvw012..."
  }'
```

### Security Notes
- Client secret is validated against the hashed version stored in database
- Generated JWT token is valid for 24 hours (configurable via `JWT_EXPIRY` env variable)
- Use the returned token in Authorization header for subsequent API calls: `Authorization: Bearer <token>`
