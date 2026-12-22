# Keycloak de producción de Prestige: imagen OPTIMIZADA (build previo) para arrancar con `start --optimized`.
# Contexto de build = raíz del monorepo:
#   docker build -f deploy/keycloak/Dockerfile -t prestige-keycloak:26.8 .
FROM quay.io/keycloak/keycloak:26.8.2 AS builder
# Opciones de build (no se pueden cambiar en runtime con --optimized).
ENV KC_DB=postgres KC_HEALTH_ENABLED=true KC_METRICS_ENABLED=true
COPY backend/infra/keycloak/themes /opt/keycloak/themes
RUN /opt/keycloak/bin/kc.sh build

# Parches del sistema base: la imagen de Keycloak no trae gestor de paquetes, así que se actualiza su árbol desde UBI 9.
# Se parte del árbol completo para conservar la base de datos RPM (si no, el escáner dejaría de ver los demás paquetes).
FROM registry.access.redhat.com/ubi9/ubi:latest AS sistema
COPY --from=quay.io/keycloak/keycloak:26.8.2 / /mnt/rootfs/
# El CI cambia este valor una vez al día para que la caché no esconda parches nuevos.
ARG APT_REFRESH=manual
RUN echo "parches: $APT_REFRESH" \
  && dnf upgrade -y --installroot /mnt/rootfs --releasever 9 --nodocs \
    --setopt=reposdir=/etc/yum.repos.d --setopt=varsdir=/etc/dnf/vars --setopt=install_weak_deps=False \
    glibc glibc-common glibc-langpack-en sqlite-libs \
  && dnf --installroot /mnt/rootfs clean all \
  && rm -rf /mnt/rootfs/opt /mnt/rootfs/var/cache/* /mnt/rootfs/var/log/* /mnt/rootfs/var/lib/dnf

FROM quay.io/keycloak/keycloak:26.8.2
COPY --from=sistema /mnt/rootfs/ /
COPY --from=builder /opt/keycloak/ /opt/keycloak/
ENV KC_DB=postgres KC_HEALTH_ENABLED=true KC_METRICS_ENABLED=true
ENTRYPOINT ["/opt/keycloak/bin/kc.sh"]
CMD ["start", "--optimized", "--import-realm"]
