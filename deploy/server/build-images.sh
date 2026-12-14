#!/bin/sh
# Construye las imágenes de Prestige en el servidor a partir de la copia del repo en ~/nix/src.
# Etiqueta la imagen anterior del BFF como prestige-bff:prod-prev-<fecha> antes de reemplazarla (rollback).
set -e
cd ~/nix/src
if docker image inspect prestige-bff:prod >/dev/null 2>&1; then
  docker tag prestige-bff:prod "prestige-bff:prod-prev-$(date +%Y%m%d-%H%M)"
fi
echo "== BFF $(date +%T)"
docker build -f backend/bff/Dockerfile -t prestige-bff:prod .
echo "== KEYCLOAK $(date +%T)"
docker build -f deploy/keycloak/Dockerfile -t prestige-keycloak:26.8 .
echo "== FIN OK $(date +%T)"
# Limpieza: las etiquetas prod-prev-* y la caché de compilación se borran a mano cuando ya no hagan falta:
#   docker image prune -a -f && docker builder prune -a -f   (no toca volúmenes ni imágenes en uso)
