# Segurança

## Modelo

O LightField é um site estático. Não tem backend, contas, cookies, analytics nem requisições a terceiros.

- Fotos e metadados ficam só no IndexedDB do aparelho e saem dele apenas por exportação explícita (menu de compartilhamento ou download).
- A Content-Security-Policy (`<meta>`, já que o GitHub Pages não permite cabeçalhos) limita scripts, estilos, workers e conexões à própria origem e bloqueia `object`, `base` e formulários.
- Textos vindos do navegador ou de ZIPs importados são escapados antes de entrar no HTML. Os ZIPs importados são validados (estrutura, chaves e tipos de imagem) e cada arquivo tem o CRC conferido.
- Câmera e sensores só são pedidos depois de um toque do usuário, sem microfone e sem geolocalização.
- Zero dependências npm. A única biblioteca de terceiros (Lucide, ícones) está fixada no repositório.

O servidor de desenvolvimento (`tools/serve.mjs`) escuta só em `127.0.0.1`. O endpoint de upload usado nos testes automáticos fica desligado, a menos que o servidor seja iniciado com `--allow-upload`.

## Relatar um problema

Abra uma *issue* sem detalhes exploráveis pedindo um contato privado, ou use o [relato privado de vulnerabilidades](https://github.com/Bernardo-vignatti/lightfield/security/advisories/new) do GitHub.
