#!/usr/bin/env bash
set -euo pipefail

# Sólo prepara el runner efímero; no instala paquetes ni omite validaciones.
# Se puede cargar la función en pruebas sin cambiar el sistema anfitrión.
normalizar_mirrors_ubuntu() {
  sed -E \
    -e 's#https?://(azure\.|[a-z0-9-]+\.ec2\.)?archive\.ubuntu\.com/ubuntu([/[:space:]]|$)#https://archive.ubuntu.com/ubuntu\2#g' \
    -e 's#http://security\.ubuntu\.com/ubuntu([/[:space:]]|$)#https://security.ubuntu.com/ubuntu\1#g' \
    "$@"
}

if [[ "${BASH_SOURCE[0]}" != "$0" ]]; then
  return 0
fi

if [[ "${GITHUB_ACTIONS:-}" != true || "${RUNNER_OS:-}" != Linux ]]; then
  echo 'Esta preparación sólo se ejecuta en runners Linux de GitHub Actions.' >&2
  exit 1
fi

sudo tee /etc/apt/apt.conf.d/80tintin-ci-network >/dev/null <<'APT'
Acquire::Retries "2";
Acquire::http::Timeout "30";
Acquire::https::Timeout "30";
APT

# El mirror regional HTTP dejó apt-get update sin progreso hasta el timeout
# del job. Conservamos suites, firmas y claves; sólo cambia el transporte/mirror.
for source in /etc/apt/apt-mirrors*.txt /etc/apt/sources.list /etc/apt/sources.list.d/*.list /etc/apt/sources.list.d/*.sources; do
  [[ -f "$source" ]] || continue
  # Ubuntu conserva firmas, suites y opciones de cada entrada. Algunos
  # runners resuelven mirror+file: mediante apt-mirrors*.txt.
  normalized=$(normalizar_mirrors_ubuntu "$source")
  printf '%s\n' "$normalized" | sudo tee "$source" >/dev/null
done
echo 'APT: mirrors oficiales HTTPS y tiempos de red acotados; verificación de firmas conservada.'
