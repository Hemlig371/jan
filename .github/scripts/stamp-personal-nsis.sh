#!/usr/bin/env bash
# NSIS compares VERSION as SemVer but VIProductVersion requires four integers.
set -euo pipefail
template=$1
version=$2
if [[ ! $version =~ ^([0-9]+\.[0-9]+\.[0-9]+)(-([0-9]+))?$ ]]; then
  echo "Expected a Personal version like 0.9.2-1, got $version" >&2
  exit 1
fi
base=${BASH_REMATCH[1]}
revision=${BASH_REMATCH[3]:-0}
sed -i "s/jan_version/$version/g; s/jan_build/$base.$revision/g" "$template"
if [[ $version != "$base" ]]; then
  sed -i "/^!define VERSION /a !define PERSONAL_LEGACY_VERSION \"$base\"" "$template"
fi
grep -Fxq "!define VERSION \"$version\"" "$template"
grep -Fxq "!define VERSIONWITHBUILD \"$base.$revision\"" "$template"
