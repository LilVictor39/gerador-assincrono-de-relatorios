"""Envia à própria conta Gmail o PDF verificado pelo ensaio da API."""

import base64
import json
import os
import smtplib
import ssl
import sys
from email.message import EmailMessage
from pathlib import Path


def main():
    conta = os.environ.get("DEMO_GMAIL", "").strip()
    senha = os.environ.get("DEMO_GMAIL_APP_PASSWORD", "").replace(" ", "")
    if not conta or not senha:
        sys.exit("Configure DEMO_GMAIL e DEMO_GMAIL_APP_PASSWORD nos Secrets do GitHub.")

    pedido = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    pdf = base64.b64decode(pedido["pdf"], validate=True)
    if not pdf.startswith(b"%PDF-"):
        sys.exit("O arquivo do pedido precisa ser um PDF válido.")

    mensagem = EmailMessage()
    mensagem["From"] = conta
    mensagem["To"] = conta
    mensagem["Subject"] = f'Relatório de vendas | Pedido {pedido["id"]}'
    mensagem.set_content(
        f'Seu relatório de vendas de outubro de 2026 está pronto.\n\n'
        f'Pedido: {pedido["id"]}\n'
        f'O PDF em anexo foi gerado na demonstração com dados de exemplo.\n'
        f'Execução: {os.environ["GITHUB_SERVER_URL"]}/{os.environ["GITHUB_REPOSITORY"]}'
        f'/actions/runs/{os.environ["GITHUB_RUN_ID"]}\n'
    )
    mensagem.add_attachment(pdf, maintype="application", subtype="pdf",
                            filename="relatorio-vendas-2026-10.pdf")
    try:
        with smtplib.SMTP_SSL("smtp.gmail.com", 465, timeout=30,
                              context=ssl.create_default_context()) as smtp:
            smtp.login(conta, senha)
            smtp.send_message(mensagem)
    except smtplib.SMTPAuthenticationError:
        sys.exit("O Gmail recusou o login. Confira o endereço e a senha de app nos Secrets.")
    except (OSError, smtplib.SMTPException):
        sys.exit("Falha na comunicação com o Gmail. Confira a caixa de entrada antes de repetir.")
    print(f'Gmail aceitou o PDF do pedido {pedido["id"]}.')


if __name__ == "__main__":
    main()
