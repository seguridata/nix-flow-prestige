#!/usr/bin/env bash
# Crea (o repara) en el Keycloak del servidor el cliente OAuth con el que Claude se conecta al MCP de Prestige.
# Usa la misma lógica que en local (deploy/keycloak/provision-mcp.mjs), ejecutada con el Node del contenedor del BFF y
# por la red interna de Docker: no publica la consola de administración ni toca usuarios, el realm o prestige-web.
#
# Se ejecuta en el servidor, junto a prestige.env (copia también provision-mcp.mjs aquí si no hay checkout del repo):
#   ./provision-mcp.sh                                  # muestra el plan, sin cambios
#   ./provision-mcp.sh --apply --check-user=<usuario>   # aplica y revisa que esa persona podría entrar
# No reinicia nada ni escribe archivos, y no imprime secretos. Se puede repetir.
set -euo pipefail

ENV_FILE="${ENV_FILE:-prestige.env}"
BFF="${BFF_CONTAINER:-prestige-bff}"
here="$(cd "$(dirname "$0")" && pwd)"
script="$here/provision-mcp.mjs"
[ -f "$script" ] || script="$here/../keycloak/provision-mcp.mjs"
[ -f "$script" ] || { echo "Falta provision-mcp.mjs junto a este script" >&2; exit 1; }
[ -f "$ENV_FILE" ] || { echo "No existe $ENV_FILE en $(pwd)" >&2; exit 1; }

get_var() { # último valor de NAME en el archivo de entorno, sin comillas envolventes
  sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1 | tr -d '\r' | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'\$/\1/"
}
KEYCLOAK_ADMIN_USER="$(get_var KC_BOOTSTRAP_ADMIN_USERNAME)"
KEYCLOAK_ADMIN_USER="${KEYCLOAK_ADMIN_USER:-kcadmin}"
KEYCLOAK_ADMIN_PASSWORD="$(get_var KC_BOOTSTRAP_ADMIN_PASSWORD)"
api_url="$(get_var API_PUBLIC_URL)"
[ -n "$KEYCLOAK_ADMIN_PASSWORD" ] || { echo "Falta KC_BOOTSTRAP_ADMIN_PASSWORD en $ENV_FILE" >&2; exit 1; }
[ -n "$api_url" ] || { echo "Falta API_PUBLIC_URL en $ENV_FILE" >&2; exit 1; }
MCP_RESOURCE_URL="$api_url/mcp" # igual que en docker-compose.yml
KEYCLOAK_URL="http://prestige-keycloak:8080"
export KEYCLOAK_ADMIN_USER KEYCLOAK_ADMIN_PASSWORD MCP_RESOURCE_URL KEYCLOAK_URL

# `-e NOMBRE` sin valor: docker lo toma de este entorno y la contraseña no aparece en la lista de procesos.
docker exec -i -e KEYCLOAK_ADMIN_USER -e KEYCLOAK_ADMIN_PASSWORD -e MCP_RESOURCE_URL -e KEYCLOAK_URL \
  ${MCP_REDIRECT_URIS:+-e MCP_REDIRECT_URIS} "$BFF" node --input-type=module - --server "$@" < "$script"
