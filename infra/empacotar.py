"""Monta o ZIP das Lambdas a partir do npm ci e imprime o SHA-256 do pacote."""
import hashlib
import sys
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

raiz = Path(__file__).resolve().parents[1]
destino = Path(sys.argv[1])
if not (raiz / "node_modules/@aws-sdk/client-sqs/package.json").is_file():
    sys.exit("Execute npm ci na raiz do projeto antes de empacotar.")
destino.parent.mkdir(parents=True, exist_ok=True)
with ZipFile(destino, "w", ZIP_DEFLATED, strict_timestamps=False) as pacote:
    for nome in ("package.json", "fixtures/vendas.json", "src", "node_modules"):
        origem = raiz / nome
        arquivos = sorted(origem.rglob("*")) if origem.is_dir() else [origem]
        for arquivo in arquivos:
            if arquivo.is_file() and ".bin" not in arquivo.parts:
                pacote.write(arquivo, arquivo.relative_to(raiz))

with destino.open("rb") as arquivo:
    print(hashlib.sha256(arquivo.read()).hexdigest())
