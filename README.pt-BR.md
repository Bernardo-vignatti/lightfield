<div align="center">

<img src="app/icons/icon-192.png" width="88" alt="LightField">

# LightField

**Captura HDRI 360° no iPhone, direto no navegador.**<br>
Bracketing real de exposição, fusão HDR linear e exportação OpenEXR / Radiance para o Blender. Sem app nativo, sem servidor, sem custo.

[![Testes e publicação](https://github.com/Bernardo-vignatti/lightfield/actions/workflows/pages.yml/badge.svg)](https://github.com/Bernardo-vignatti/lightfield/actions/workflows/pages.yml)
[![Licença MIT](https://img.shields.io/badge/licen%C3%A7a-MIT-5de0bd)](LICENSE)
![PWA](https://img.shields.io/badge/PWA-Safari%20iOS-14191d)
![Dependências](https://img.shields.io/badge/depend%C3%AAncias-0-5de0bd)
![Blender](https://img.shields.io/badge/Blender-5.3-e87d0d?logo=blender&logoColor=white)

[**Abrir o app**](https://bernardo-vignatti.github.io/lightfield/) · [Read in English](README.md) · [Diagnóstico do iPhone](https://bernardo-vignatti.github.io/lightfield/diagnostico.html) · [Plano técnico](docs/PLANO_TECNICO.md)

<img src="docs/images/hero.png" alt="Telas do LightField: captura guiada, panorama processado e mapa de cobertura" width="100%">

</div>

## Por que existe

Um HDRI feito no próprio set ilumina e reflete o CGI com a luz real do lugar. As ferramentas para isso costumam exigir câmera dedicada, tripé panorâmico e software pago. O LightField tenta o caminho mais acessível: o iPhone que já está no bolso, guiado ponto a ponto, com o processamento todo feito no aparelho.

O projeto segue uma regra: **nunca fingir HDR**. A exposição de cada foto é medida nos próprios pixels. Se o navegador ignorar o pedido de exposição, o resultado é rotulado como LDR, com nome de arquivo e relatório dizendo isso.

## Recursos

| | |
|---|---|
| 🎯 **Captura guiada** | Alvos numa esfera virtual (360° × 180°, zênite e nadir). O plano é calculado a partir do campo de visão real da câmera, e o disparo é automático quando o alvo fica alinhado e estável. |
| 📸 **Bracketing real** | Usa obturador (`exposureTime`) ou compensação (`exposureCompensation`) quando o navegador expõe, espera a exposição estabilizar e registra a EV pedida, a informada e a **medida**. |
| 🧮 **Fusão HDR linear** | Alinhamento MTB entre exposições, pesos por confiança, rejeição de fantasmas e EV verificada nos pixels. |
| 🌐 **Costura esférica** | Projeção equiretangular 2:1, correção da deriva do giroscópio por correlação de imagem, compensação de exposição entre direções e preenchimento de lacunas. |
| 🔭 **Autocalibração** | O campo de visão real é estimado pelas próprias sobreposições (ou lido do EXIF da foto). Não depende de calibração manual. |
| 🌗 **Exposição por EXIF** | Com `takePhoto`, cada foto traz tempo de exposição e ISO reais. As direções são normalizadas por física, não por estimativa, e pixels estourados dão lugar a quadros vizinhos mais escuros. |
| 💾 **Exportação** | **OpenEXR** (half float, compressão ZIP) e **Radiance .hdr** lineares, prévia JPEG com tone mapping e ZIP da sessão com os originais e os metadados. |
| 📴 **Offline e privado** | PWA instalável, IndexedDB, service worker. Nenhuma foto, localização ou metadado sai do aparelho. |
| 🧪 **Modo demonstração** | Fluxo completo com um panorama de exemplo, sinalizado como **simulado** em todas as telas. |
| 🩺 **Diagnóstico** | Página que testa no aparelho o que o Safari realmente permite, medindo o efeito no brilho e não só o que a API anuncia. |

<table>
<tr>
<td width="25%"><img src="docs/images/screen-capture.png" alt="Captura guiada"></td>
<td width="25%"><img src="docs/images/screen-coverage.png" alt="Cobertura esférica"></td>
<td width="25%"><img src="docs/images/screen-result.png" alt="Panorama processado"></td>
<td width="25%"><img src="docs/images/screen-settings.png" alt="Configurações"></td>
</tr>
<tr align="center"><td>Captura guiada</td><td>Cobertura medida</td><td>Resultado 360°</td><td>Configurações</td></tr>
</table>

## Testado no iPhone

Diagnóstico real em 20/12/2026 (iPhone com iOS 18.7, Safari 27.2), mais uma sessão completa de 32 direções:

| Recurso | Resultado no aparelho |
|---|---|
| Câmera traseira | 3024 × 4032 (12 MP) no vídeo e na foto |
| `takePhoto` | ✅ funciona, com EXIF (tempo de exposição, ISO, focal) |
| Giroscópio / movimento | ✅ 60 Hz, com permissão |
| Balanço de branco travado | ✅ `whiteBalanceMode: manual` |
| Zoom 0,5× (ultra-angular) | ✅ anunciado (0,5× a 10×) |
| Controle de exposição (`exposureTime`, `exposureCompensation`, `iso`) | ❌ **não exposto pelo Safari** |
| Processamento 4K no próprio iPhone | ✅ 4,7 s (Web Worker) |

**Conclusão:** hoje o Safari não permite bracketing real. O LightField detecta isso e entrega um panorama **LDR**, rotulado como LDR. A faixa além de um único quadro vem só da autoexposição variar entre direções, medida e normalizada pelo EXIF. HDR verdadeiro continua disponível pela fusão de panoramas 360° externos, e o bracketing passa a funcionar automaticamente se o WebKit expuser os controles.

## Como funciona

```mermaid
flowchart LR
  A[DeviceOrientation<br>pose de cada foto] --> C
  B[getUserMedia<br>bracket −2 / 0 / +2 EV] --> C[Sessão<br>IndexedDB]
  C --> D[Alinhamento MTB<br>+ EV medida]
  D --> E[Fusão HDR<br>linear]
  E --> F[Correção de deriva<br>NCC no yaw]
  F --> G[Projeção<br>equiretangular]
  G --> H[EXR / HDR]
  H --> I[Blender<br>Environment Texture]
```

O processamento roda num **Web Worker**, então a interface não trava. Os detalhes de cada etapa, as decisões e as medições estão no [plano técnico](docs/PLANO_TECNICO.md).

## Usar no iPhone

1. Abra **[bernardo-vignatti.github.io/lightfield](https://bernardo-vignatti.github.io/lightfield/)** no Safari.
2. **Compartilhar › Adicionar à Tela de Início** (no iOS 26, ative *Abrir como App Web*).
3. Abra pelo ícone e permita **Câmera** e **Movimento e Orientação**.
4. Antes da primeira sessão: **Configurações › Calibrar campo de visão**.
5. **Nova captura real**: fique no centro da cena e gire o corpo em torno do iPhone, na vertical. A direção encarada ao iniciar vira o centro do HDRI.
6. **Resultado › Processar** e exporte o EXR. Exporte também o **ZIP da sessão**, porque o Safari pode apagar dados de sites.

Para 8K, abra o app no Edge ou Chrome do PC, use **Importar ZIP** e processe lá. É o mesmo código, com mais memória.

## No Blender

```powershell
blender --python tools\blender\lightfield_world.py -- "LightField_sessao_4096x2048_HDR.exr" 0 1
```

O script monta o World com *Environment Texture* em **Linear Rec.709**, *Mapping* (rotação em graus) e *Strength*. Para conferir um arquivo:

```powershell
blender --background --factory-startup --python tools\blender\check_hdri.py -- arquivo.exr
```

Ele mostra se a imagem é float, o valor máximo, a fração acima de 1.0, a faixa em stops e a razão luz/sombra numa esfera renderizada no Cycles. Arquivos com sufixo `_LDR` ou `_DEMO` não são HDRI verdadeiros.

## Desenvolvimento

Requer só o **Node.js 20+**. Não há dependências npm.

```powershell
npm.cmd run dev          # http://localhost:5173
npm.cmd test             # 16 testes: geometria, fusão, costura, FOV, EXR/HDR, ZIP, pipeline completo
npm.cmd run build        # confere o cache offline e gera dist/
npm.cmd run screenshots  # regenera as imagens deste README (Edge headless)
```

> Câmera e giroscópio do iPhone exigem **HTTPS**. O servidor local serve para a demonstração e para processar ZIPs no PC. Teste no aparelho pelo GitHub Pages.

A publicação é automática: cada push na `main` roda os testes, gera o build e publica no GitHub Pages (`.github/workflows/pages.yml`).

<details>
<summary><b>Estrutura do projeto</b></summary>

```
app/                    site publicado (PWA)
├─ index.html           interface (Sessões, Captura, Cobertura, Resultado, Configurações)
├─ diagnostico.html     teste de hardware no iPhone
├─ sw.js                cache offline (network-first)
└─ js/
   ├─ geometry.js       orientação W3C → câmera, plano de pontos, cobertura
   ├─ hdr.js            linearização, EV medida, alinhamento MTB, fusão
   ├─ stitch.js         projeção, correção de deriva, ganho, preenchimento
   ├─ pipeline.js       sessão → panorama (Web Worker)
   ├─ writers.js        OpenEXR (half + ZIP) e Radiance RGBE
   └─ camera.js · sensors.js · store.js · zip.js · exif.js · demo.js · main.js
tests/                  node --test
tools/                  servidor local, build, ícones, screenshots, scripts do Blender
docs/                   plano técnico e imagens
```
</details>

## Validação

| Verificação | Resultado |
|---|---|
| Cobertura do plano de captura | 100% da esfera em 4 campos de visão diferentes |
| EV medida vs. real | erro < 0,05 EV |
| Fusão −2/0/+2 EV | erro máximo de 0,12 stop na faixa coberta |
| Deriva do giroscópio (até 4°, imagens reais) | resíduo médio de 0,09° |
| Câmera que ignora o pedido de exposição | classificada como **LDR** |
| FOV errado na sessão (43° vs. 50° reais) | estimado 49,98° pelas imagens |
| Autoexposição ±1,5 EV entre direções + EXIF | erro médio de 0,019 stop |
| Sessão real no iPhone (32 direções) | FOV estimado por 27 pares; deriva de até 3,9° corrigida |
| EXR/HDR no Blender 5.3.1 | float linear, sol de 5000× preservado, sem NaN/Inf |

## Limitações conhecidas

- **O Safari do iPhone não expõe controle de exposição** (verificado em aparelho). Sem bracketing, o resultado é LDR: sol e lâmpadas fortes ficam cortados. O código de bracketing já está pronto para quando o WebKit liberar.
- Sem RAW: o navegador entrega quadros de 8 bits já processados. A linearização assume a curva sRGB.
- Pitch e roll vêm da gravidade e não são refinados. Só o yaw (a deriva) é corrigido pela imagem.
- Parallax só desaparece girando em torno do centro óptico. Um tripé panorâmico é o ideal.
- No iPhone, o processamento vai até 4K. O 8K fica para o PC.

## Roadmap

- [x] Captura guiada, bracketing real, fusão, costura, EXR/HDR, PWA offline
- [x] Validação no Blender e testes automáticos
- [x] Diagnóstico em iPhone físico; FOV automático, EXIF e ultra-angular
- [ ] Remoção de parallax de objetos próximos (costura com otimização de seam)
- [ ] Calibração da curva de resposta (Debevec) quando o obturador for controlável
- [ ] Remoção do operador no nadir

## Privacidade e segurança

Sem contas, sem analytics, sem requisições a terceiros. A Content-Security-Policy restringe scripts, estilos, workers e conexões à própria origem. As sessões ficam só no IndexedDB do aparelho e saem dele apenas quando você exporta. Veja [SECURITY.md](SECURITY.md).

## Créditos

- Panorama de demonstração: *Ballawley Park*, Savva Zakharov / [Poly Haven](https://polyhaven.com/a/ballawley_park) (CC0).
- Ícones: [Lucide](https://lucide.dev) (ISC), em `app/assets/LUCIDE-LICENSE`.
- Código sob licença [MIT](LICENSE).
