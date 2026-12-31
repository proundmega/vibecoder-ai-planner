#!/usr/bin/env bash
# User role ticket access tests

test_user_role_ticket_access() {
  echo ""
  echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
  echo "  User Role Ticket Access"
  echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"

  local code
  code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/auth/register" \
    -H "Content-Type: application/json" \
    -d '{"name":"Bob","email":"bob@integration.test","password":"password123"}')
  assert_status "Register regular user" "201" "$code"

  local token
  token=$(login "bob@integration.test" "password123")

  local login_body
  login_body=$(curl_sf -X POST "$BASE/api/auth/login" \
    -H "Content-Type: application/json" \
    -d '{"email":"bob@integration.test","password":"password123"}')
  local user_role
  user_role=$(echo "$login_body" | grep -o '"role":"[^"]*"' | cut -d'"' -f4)
  assert_field "Default user role is project_admin" "role" "project_admin" "$user_role"

  local admin_token
  admin_token=$(seed_user "alice@integration.test" "password123")
  local proj_id
  proj_id=$(curl_sf -X POST "${BASE}/api/v1/projects" \
    -H "Content-Type: application/json" \
    -H "Authorization: Bearer $admin_token" \
    -d '{"name":"Role Test Project","description":""}' \
    | grep -o '"id":"[^"]*"' | cut -d'"' -f4)

  local ticket_body
  ticket_body=$(curl_sf -X POST "${BASE}/api/v1/projects/$proj_id/tickets" \
    -H "Content-Type: application/json" \
    -H "Authorization: Bearer $token" \
    -d '{"title":"User Role Ticket","description":"Created by regular user"}')
  assert_has_field "Regular user can create tickets" "id" "$ticket_body"

  # fg-175: a non-member cannot list project tickets.
  local denied_code
  denied_code=$(curl -s -o /dev/null -w '%{http_code}' "${BASE}/api/v1/projects/$proj_id/tickets" \
    -H "Authorization: Bearer $token")
  assert_status "Non-member cannot list project tickets" "403" "$denied_code"

  # Project membership grants list access.
  local bob_id
  bob_id=$(docker_exec_out vibecode-postgres psql -U postgres -d vibecode -t -c \
    "SELECT id FROM users WHERE email='bob@integration.test';" | tr -d ' ')
  docker_exec vibecode-postgres psql -U postgres -d vibecode -t -c \
    "INSERT INTO project_memberships (project_id, user_id) VALUES ($proj_id, $bob_id) ON CONFLICT DO NOTHING;" \
    >/dev/null 2>&1 || true
  local list_body
  list_body=$(curl_sf "${BASE}/api/v1/projects/$proj_id/tickets" \
    -H "Authorization: Bearer $token")
  assert_has_field "Project member can list tickets" "id" "$list_body"

  local ticket_id
  ticket_id=$(echo "$ticket_body" | grep -o '"id":"[^"]*"' | cut -d'"' -f4)
  local single_body
  single_body=$(curl_sf "${BASE}/api/v1/tickets/$ticket_id" \
    -H "Authorization: Bearer $token")
  assert_field "Regular user can get ticket by id" "title" "User Role Ticket" "$(echo "$single_body" | grep -o '"title":"[^"]*"' | cut -d'"' -f4)"
}
test_user_role_ticket_access
