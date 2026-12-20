# LightField — plano técnico e pesquisa de compatibilidade

Data: 20/12/2026 · versão 0.1.0

## 1. O que foi pesquisado (Safari iOS)

| API | O que a pesquisa diz | Conclusão |
|---|---|---|
| `getUserMedia` (câmera traseira) | Suportado desde o iOS 11, exige HTTPS e gesto do usuário | Disponível |
| `MediaStreamTrack.getCapabilities` | Caniuse: suportado no iOS Safari 11+. Bug WebKit 270779 (2024, iOS 16.4) mostra `whiteBalanceMode` anunciado | Disponível, conteúdo varia por aparelho |
| `exposureMode` / `exposureTime` / `exposureCompensation` / `iso` | Nenhuma fonte primária confirma controle **efetivo** no iOS. Há dumps de constraints com `exposureCompensation` anunciado, sem plataforma clara | **Não verificado.** Precisa do diagnóstico no aparelho |
| `ImageCapture.takePhoto` | WebKit 262467 (2023) marcado como resolvido. Caniuse diverge entre desktop (Safari 18.4+) e iOS. Relatos de "ImageCapture is not defined" | **Não verificado** no iOS |
| `DeviceOrientationEvent.requestPermission` | Obrigatório no iOS 13+, dentro de um toque | Disponível (implementado) |
| `OffscreenCanvas` 2D em Worker | Safari 16.4+ | Disponível (fallback para a thread principal) |
| `CompressionStream` | Safari 16.4+ | Disponível (EXR com compressão ZIP) |
| `requestVideoFrameCallback` | Safari 15.4+ | Disponível (fallback por timer) |
| IndexedDB com Blob, `navigator.storage.persist` | Suportado; o Safari pode apagar dados de sites sem uso | Implementado com aviso para exportar ZIP |

Fontes: caniuse.com (mdn-api_mediastreamtrack_getcapabilities, mdn-api_imagecapture_takephoto, imagecapture), bugs.webkit.org (270779, 280970, 262467, 312508), github.com/w3c/mediacapture-image (implementation-status.md), developer.apple.com/forums/thread/724230, MDN.

**Consequência de projeto:** nenhuma decisão depende de suposições sobre o iOS. O app lê as capacidades em tempo de execução e **confere o efeito nos pixels** antes de chamar algo de HDR.

## 1.1 Resultado do diagnóstico no aparelho (20/12/2026)

iPhone com iOS 18.7 / Safari 27.2 (tela 402×874):

- **Exposição:** `exposureCompensation`, `exposureMode`/`exposureTime` e `iso` **não são anunciados**. Bracketing real é impossível no Safari hoje.
- **Resolução:** vídeo de 3024×4032 (também 2160×3840, 1440×1920, 1080×1920, 960×1280).
- **`takePhoto`:** 3024×4032, JPEG com EXIF, ~1,2 s, ~9 MB.
- **WB:** `manual` aceito (getSettings acompanha). Foco: só `focusDistance.min` anunciado, sem modo.
- **Zoom:** 0,5× a 10× na câmera dupla (0,5× usa a ultra-angular).
- **Sensores:** orientação e movimento a 60 Hz, `webkitCompassHeading` presente. IndexedDB com Blob ok, cota de ~41 GB.

Sessão real (32 direções, quadros de vídeo): o FOV padrão (51°) estava errado; as imagens indicaram **49,1°** (corte de estabilização do vídeo). A autoexposição variou 5,4 EV entre as direções. Mudanças na v0.2.0: FOV estimado pelas sobreposições, `takePhoto` como padrão com EXIF para normalizar a exposição e para ler a focal, pixels estourados com peso quase nulo na costura e no ganho, e opção de lente 0,5×.

## 2. Testes físicos necessários no iPhone (só estes)

Abra `https://<usuario>.github.io/lightfield/diagnostico.html` no Safari e rode os botões 1 a 4. Envie o JSON salvo.

1. **Câmera + sensores:** resolução efetiva, capacidades e eventos do giroscópio.
2. **Exposição:** para cada controle anunciado, aplica o valor, espera estabilizar e compara `getSettings` com o brilho medido. Resultado: *efetivo*, *anunciado sem efeito* ou *indisponível*.
3. **Resoluções:** maior quadro de vídeo obtido (define o detalhe máximo do panorama).
4. **Foto × quadro:** se `takePhoto` existe, a resolução e se há EXIF.

Com esse JSON fecho três pontos: o método de bracketing padrão, o FOV inicial por modelo de iPhone e se `takePhoto` vale a pena.

## 3. Arquitetura

- **PWA estática**, ES modules sem bundler, sem dependências npm. Node só para testes, servidor local e build.
- **Web Worker** para todo o processamento (`pipeline.js`). Fallback na thread principal se `OffscreenCanvas` faltar.
- **IndexedDB**: metadados da sessão + JPEGs originais (Blob). Exportação/importação em ZIP próprio (STORED + CRC32; lê DEFLATE).
- **Service worker** network-first com cache de reserva (3 s), para funcionar offline em locais de captura.

## 4. Pipeline de captura

1. Orientação: `alpha/beta/gamma` (W3C, Z-X'-Y'') → matriz → base da câmera (frente = −z do aparelho). Yaw relativo, zerado ao iniciar. "Reancorar" corrige a deriva ao retomar.
2. Plano: anéis de pitch constante + zênite + nadir, calculados do FOV real. A quantidade por anel cresce até a faixa do anel estar coberta com a sobreposição pedida (verificação numérica).
3. Disparo: alinhado (erro < tolerância), estável (`rotationRate` < limite) e mantido pelo tempo configurado.
4. Bracket: `exposureTime` (manual, ISO fixo) > `exposureCompensation` > nenhum (LDR). Entre exposições, espera a imagem estabilizar (3 quadros com variação < 1,5%). Registra a EV pedida, a informada (`getSettings`) e a medida.

## 5. Pipeline de processamento

1. Por direção: decodifica → alinha o bracket (MTB de Ward, pulado se a imagem estiver mais de 50% estourada ou preta) → **EV medida** (mediana de log₂ das razões lineares em pixels bem expostos nos dois quadros).
2. EV usada: a medida. O tempo informado pelo navegador vale quando a medição o confirma (±0,5 EV). Sem medição e sem valor informado ou EXIF, o quadro é **descartado**. Variação real menor que 1 EV classifica a direção como LDR.
3. Fusão: média ponderada (tenda no canal mais claro × min(4, 2^EV)), rejeição de fantasmas contra a referência (> 1 EV de diferença), e o quadro mais escuro ou mais claro onde tudo satura ou fica preto.
4. Pré-filtro na resolução angular do panorama (média de área) e cópia pequena para o guia.
5. **Correção de deriva:** busca 1D do yaw em torno do eixo vertical do mundo (±6°, passos 0,5 → 0,1 → 0,03°), maximizando a NCC do log da luminância contra o guia de 512 px. O **ganho** entre direções é a mediana das razões na sobreposição.
6. Splat equiretangular com pena `((1−|x|)(1−|y|))⁴`, para que o quadro mais central domine (costura estreita, menos fantasma).
7. Normalização, preenchimento push-pull das lacunas (reporta % por ângulo sólido), faixa dinâmica (0,1–99,9%).
8. Classificação: `hdr` (≥ 90% das direções com bracket real), `hdr-parcial`, `ldr`, `demo`.

## 6. Exportação

- **OpenEXR**: scanline, canais B,G,R em half, compressão ZIP (blocos de 16 linhas, reordenação + preditor, zlib). Acima de 65504 fica em 65504 (nunca Inf).
- **Radiance .hdr**: RGBE sem RLE (válido, lido pelo Blender).
- **JPEG**: só prévia com tone mapping (ACES aproximado). Nunca usado como dado.
- **ZIP da sessão**: originais intactos, `session.json` com os metadados realmente coletados, relatório, LEIA-ME.

## 7. Resultados medidos

| Verificação | Resultado |
|---|---|
| Cobertura do plano (4 FOVs) | 100% da esfera; ≥ 98,5% com a sobreposição exigida |
| EV medido vs. real | erro < 0,05 EV |
| Fusão −2/0/+2 | erro máximo 0,12 stop dentro da faixa; um quadro só erra > 1 stop |
| Costura com deriva e ganho 0,7 | erro médio 0,019 stop |
| Deriva injetada em imagens reais (demo), até 4,08° | resíduo médio 0,09°, máximo 0,21° |
| Câmera que ignora o pedido de exposição | classificada LDR (teste automático) |
| Sol 3,3 com bracket −2/0/+2 | recuperado 3,44 (4%) |
| Blender 5.3.1: EXR/HDR sintético (sol 5000) | float linear, máx. 4821, 15,2 stops, sem NaN |
| Blender: fusão 360° vinda do navegador | máx. 10,2 (real ≈ 9,75), 19,7 stops |

## 8. Próximos passos

1. Rodar o diagnóstico no iPhone e ajustar padrões (método de bracket, FOV por modelo).
2. Se `exposureTime` for efetivo: calibrar a curva de resposta (Debevec) em vez de assumir sRGB.
3. Se `takePhoto` respeitar a exposição e tiver resolução maior: usar como padrão.
4. Refinamento global de pose (bundle adjustment) se a deriva real superar o que a correção sequencial resolve.
