#!/usr/bin/env bash
# Stage the signed amd64 ngrok binary without changing the VM's APT configuration.
set -euo pipefail
umask 077

if [[ $# != 1 || $EUID == 0 || $(dpkg --print-architecture) != amd64 ]]; then
    echo "Use uma conta sem sudo na VM amd64: $0 NOVO_DIRETORIO" >&2
    exit 2
fi

mkdir -m 700 -- "$1"
stage=$(cd -- "$1" && pwd -P)
if [[ ! $stage =~ ^/[A-Za-z0-9._/-]+$ ]]; then
    echo "Use um caminho sem espaços ou caracteres especiais." >&2
    exit 2
fi

mkdir -m 700 -- "$stage"/{gnupg,lists,archives,download,empty}
curl --proto '=https' --tlsv1.2 --fail --silent --show-error \
    https://ngrok-agent.s3.amazonaws.com/ngrok.asc -o "$stage/ngrok.asc"
keys=$(gpg --homedir "$stage/gnupg" --batch --with-colons --show-keys "$stage/ngrok.asc")
fingerprints=$(awk -F: '$1 == "pub" { primary = 1 } $1 == "fpr" && primary {print $10; primary = 0}' <<<"$keys")
if [[ $fingerprints != F0271FCF712CF2E39901F1A30E61D3BBAAEE37FE ]]; then
    echo "Chave de assinatura do repositório ngrok não reconhecida." >&2
    exit 1
fi
gpg --homedir "$stage/gnupg" --batch --dearmor --output "$stage/ngrok.gpg" "$stage/ngrok.asc"

cat > "$stage/ngrok.list" <<EOF
deb [arch=amd64 signed-by=$stage/ngrok.gpg] https://ngrok-agent.s3.amazonaws.com buster main
EOF
cat > "$stage/apt.conf" <<EOF
Dir::Etc::main "/dev/null";
Dir::Etc::parts "$stage/empty";
Dir::Etc::sourcelist "$stage/ngrok.list";
Dir::Etc::sourceparts "$stage/empty";
Dir::State::lists "$stage/lists";
Dir::Cache::archives "$stage/archives";
Dir::Cache::pkgcache "";
Dir::Cache::srcpkgcache "";
EOF

export APT_CONFIG="$stage/apt.conf"
apt-get update
cd -- "$stage/download"
version=3.39.16
apt-get download "ngrok=$version"
dpkg-deb -x "ngrok_${version}_amd64.deb" "$stage/extracted"
install -m 0755 -- "$stage/extracted/usr/local/bin/ngrok" "$stage/ngrok"
"$stage/ngrok" version
