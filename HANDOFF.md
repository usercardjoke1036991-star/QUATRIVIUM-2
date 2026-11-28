# HANDOFF — QUATRIVIUM

Documento para otro asistente, sin contexto previo. Los datos salen del código de la rama `cursor/soberania-contratos-8e15` y de la rama que la continúa (`cursor/paris-mora-safe-3d2a`). `9ac28b2` ya no es la punta: quedó atrás, con Cancún en Forge y la quita de reputación a las 48 h. El dueño es Jose. Habla español. Las respuestas hacia él van en español, cortas.

## 1. Qué es

QUATRIVIUM es una app de microcrédito descentralizada. Corre en Arbitrum One con LUSD. No hay servidor de la empresa, no hay mantenimiento y el usuario no configura nada: la billetera nace en el teléfono, los RPC públicos ya vienen puestos y las reglas viven en los contratos.

Paquete Android: `com.quatrivium.sovereign`. Esquema: `quatrivium-sovereign://`. App: Expo 54, React Native 0.81.5, TypeScript. Contratos: Solidity 0.8.24, Hardhat y Foundry. Licencia del `package.json`: 0BSD.

## 2. Decisiones cerradas

No reabrirlas. Si un texto del repo viejo las contradice, manda esta lista.

- Red: Arbitrum One, chainId `42161`. LUSD `0x93b346b6BC2548dA6A1E7d98E9a421B42541425b`, 18 decimales, paridad 1:1. No hay oráculo de precio. BOLD no se usa.
- El identificador de WalletConnect que empieza por `54` y acaba en `ec` es público: sigue en el historial de `main` y en `eas.json` de commits viejos. No está en la punta de esta rama. No vuelvas a escribir el valor completo.
- Sin Rust. El análisis previo no halló beneficio. El producto es Solidity + la app.
- Tres admins. La votación es fija: 2 de 3. Espera de 72 h (`TIMELOCK_DELAY`). La propuesta no caduca. Votan `addAdmin`, `removeAdmin` y `pausarPrestamosNuevos`. Nadie pausa solo. La pausa dura 7 días y se levanta sola. Después hay 7 días de descanso (`pausaReposoHasta`) antes de votar otra. Pagos, liquidaciones y Reserva siguen.
- El pool está cerrado para siempre. `retirarLiquidez` revierte con `"pool locked"`. Ni un admin lo retira.
- Alta: 4 LUSD de una vez en `QuatriviumAlta.pagarRegistro`: 1 al fundador, 1 al bote de Reserva, 1 apartado para el padrino, 1 de sello a Credit. `pagarVerificacion` deja el 5 % de ese sello en `fondoSeguro` y el 95 % en la liquidez. Sin invitación, `registrarHumanoConPadre(address(0))` cuelga del fundador. El 1 apartado se suelta al pagar el primer L1: a quien invitó si `cobradorListo`, si no al pool. A los 7 días sin ese pago, `vencerPadrinoAlPool` lo manda al pool. Una cuenta no puede nombrarse a sí misma. Una segunda cuenta sí puede nombrar a la primera; el 1 que cobra sale de los 4 que la segunda pagó. El fundador cobra ese 1 LUSD del alta en la misma transacción, más el 15 % del interés (`FUNDADOR_BP = 1500`). Solo el fundador rota su billetera (`proponerFundador` / espera 72 h). No necesita alta ni L1 pagado: el constructor lo marca verificado y el cobro del 15 % no pasa por `cobradorListo`.
- Fondo de seguro: 5 % de lo que entra al pool (`SEGURO_BP = 500` en `QuatriviumFamaLib`). Solo absorbe el principal de un impago castigado. Nadie lo retira. `collectedFees` no crece: `liquidate` no cobra fee ni mueve LUSD.
- Reserva: nivel 10 o más (`NIVEL_MINIMO`), bloqueo 30 días (`LOCK`), tope 12 % anual (`MAX_APY_BP = 1200`) pagado del bote, principal siempre devuelto. Sin owner ni guardianes y sin retiro del bote. Los 3 admins (quórum 2, 72 h) solo votan su propia entrada o salida.
- El fundador cobra 5 % (menos de 50 LUSD), 8 % (desde 50 y menos de 500) o 12 % (≥500) del rendimiento pagado del bote y del extra de comisión, según el tramo del principal (corteFundadorBp).
- EIP-7702 (decisión de Jose, 15 nov, 9e6525c): las entradas exigen msg.sender == tx.origin y msg.sender.code.length == 0 (QuatriviumCredit._soloEOA :241, QuatriviumAlta.pagarRegistro :54, QuatriviumFamaCaja :267/:278/:301/:322, QuatriviumReserva.onlyEOA :112); las salidas aceptan a cualquiera y solo mueven lo de msg.sender (QuatriviumCredit.pagarPrestamo :707, QuatriviumReserva.desbloquear :203); la verificación no usa tx.origin (QuatriviumFamaLib.usuarioVerificacion :486, exige cargoDe distinto de cero). Sin chequeo EOA, por diseño, quedan también las de mantenimiento: QuatriviumCredit.marcarMorosoSiVencido :848 (cualquiera, solo si está vencido), QuatriviumCredit.liberarSelloPrimeraSiExpiro :1064 (cualquiera, solo si expiró) y QuatriviumAlta.vencerPadrinoAlPool :90 (exige sello de 1 LUSD y padrino vencido).
- Liquidación: 48 h de gracia (`LIQUIDACION_GRACIA`) más la caída leída de la ronda anterior del feed, más 1 h después de que vuelve (`SEQUENCER_GRACIA`). El feed de uptime solo publica cuando el sequencer cambia de estado: `answer == 0` es arriba aunque `updatedAt` tenga meses. No hay tope de 24 h. Si el feed falla, `startedAt` es cero o la llamada revierte, se posponen las liquidaciones. Préstamos y pagos no. Sin feed (Hardhat y Sepolia) solo aplican las 48 h. El liquidador no pone el principal ni cobra premio. `liquidate` es un castigo contable: el fondo de seguro y, si no alcanza, el pool reconocen la pérdida, y el principal queda en `castigado[deudor]`. La deuda no se borra: el deudor sigue moroso y sin préstamos nuevos hasta pagarla, cuando quiera, en cuotas o completa, y lo que paga vuelve al pool. Las 48 h entre préstamos (`COOLDOWN_PRESTAMO`) cuentan desde el pago que cierra. A los 30 días del vencimiento (`GRACIA_MORA`) sus comisiones y bonos van al pool, aunque nadie lo haya marcado. La quita fija de reputación (`penalizacionPorMora`, 200) espera ese mismo plazo y se aplica una sola vez; liquidar a las 48 h no la descuenta, y pagar la deuda entera antes del día 30 la evita. Feed obligatorio en chainId 42161: `0xFdB631F5EE196F0ed6FAa767959853A9F217697D`. El constructor revierte `SequencerFeedRequerido` si en 42161 el feed es cero.
- Para cobrar unilevel, padrino, fama o racha hay que tener alta y L1 pagados (`cobradorListo`). Si no, esa parte entra al pool. La racha solo cuenta préstamos de nivel 2 o más pagados a tiempo (`QuatriviumFamaCaja`).
- Avisos: notificaciones locales del teléfono (`expo-notifications`). El mensaje privado por Nostr está oculto hasta que exista cifrado. La mora no se publica. Perfiles, usernames y leaderboard salen de la cadena, no de un servidor.
- Se distribuye solo el APK firmado. `QuatriviumApk` guarda versionCode, el hash del archivo, la fecha y la huella SHA-256 del certificado de firma. Esa huella es la misma en todas las versiones. Solo el fundador publica. No se borra. La app lee la huella del certificado con el módulo nativo `modules/quatrivium-signing-cert` (no se compila en los tests). Vacío o sin lectura: «versión no verificada». Igual: coincide. Distinta: aviso fuerte. La prueba en un teléfono se hace al compilar. Cualquier persona puede comparar a mano el hash del archivo con el registro.
- La dirección de fundador debe ser una billetera de varias firmas o una billetera física con respaldo. Si se pierde, nadie publica hashes ni cobra su parte. `scripts/deploy-arbitrum-sovereign.cjs` lo avisa y exige `CONFIRM_FOUNDER_WALLET=yes`.
- Prohibido en código, config, CI y textos: Play Store, Expo OTA, Render, Fly, Hetzner, Telegram, Binance, Resend, Namecheap, Textbelt, Twilio, WhatsApp y Sumsub. El escáner es `scripts/check-external-services.mjs`.

La escalera de 1000 niveles, las tasas, el reparto del alta de 4 LUSD y los porcentajes de fundador, unilevel, fama y Reserva no se cambian salvo que Jose lo pida por escrito.

## 3. Mapa del repo

| Ruta | Qué es |
| --- | --- |
| `contracts/QuatriviumCredit.sol` | Núcleo: préstamos, pool, interés, liquidación, admins, sequencer, fondo de seguro. |
| `contracts/QuatriviumAlta.sol` | Alta de 4 LUSD y el 1 del padrino. |
| `contracts/QuatriviumReserva.sol` | Bote y bloqueos de 30 días. |
| `contracts/QuatriviumFamaCaja.sol` | Fama, canje y racha. |
| `contracts/libraries/QuatriviumFamaLib.sol` | Reparto de interés, seguro y fama. Vive en librería por el límite EIP-170. |
| `contracts/QuatriviumApk.sol` | Historial de hashes del APK. Aparte de Credit a propósito. |
| `contracts/QuatriviumLeveling.sol` | Hitos y asientos, fuera del bytecode de Credit. |
| `contracts/LoanLadder.sol` | Niveles 101–1000, cuotas y `requiredCount`. |
| `contracts/libraries/LoanTierSeed.sol` | Tabla de los niveles 1–100 (monto, tasa, días). |
| `app/`, `components/`, `hooks/`, `services/`, `constants/`, `utils/`, `i18n/` | App. Entrada: `app/index.tsx`. Billetera: `services/appWallet.ts`. Ranking: `services/fameLeaderboard.ts` y `utils/fameRoster.ts`. Superficie soberana (RPC, Nostr, APK, alta): `utils/sovereignSurface.ts`. |
| `constants/deployedAddresses.ts` | Mainnet: LUSD y la billetera de donación `0x5023bf46dB7458B9bb9152a7ffE64f195CD1a047` ya escritos. `contract`, `reserva`, `fama` y `alta` están vacíos. No inventar direcciones. |
| `constants/arbitrum.ts`, `constants/rpcConfig.ts` | Arbitrum One (42161) y Arbitrum Sepolia (421614). RPC públicos con respaldo. |
| `test/` | Tests Hardhat (Mocha). |
| `forge-test/` | Tests Foundry. `lib/forge-std` está en `.gitignore`. |
| `scripts/deploy-arbitrum-sovereign.cjs` | Despliegue cuando Jose lo autorice. |
| `scripts/check-i18n.mjs`, `scripts/check-external-services.mjs`, `scripts/check-production.mjs` | Los usa `typecheck` y CI. No son meta-tooling de README. |
| `.github/workflows/ci.yml` | En `main` y en pull requests: Hardhat, typecheck, lint, format, escáner, `production:check:ci`. Node 22. No compila APK. |
| `web/` | Página estática de invitación y de descarga. Sin hosts de terceros. Los tests la leen. Sirve para IPFS cuando Jose lo pida. El SHA-256 escrito en `web/invite/index.html` es un valor fijo de la página, no el registro on-chain. |
| `foundry.toml`, `hardhat.config.cjs` | Optimizer runs 1, viaIR, `bytecodeHash` none, revert strings strip. |

Compilador Hardhat: `metadata.appendCBOR: false` y `bytecodeHash: "none"`. Por eso el tamaño que cuenta para EIP-170 es el `deployedBytecode` del artifact de Hardhat.

## 4. Estado por fase

Todas en `cursor/soberania-contratos-8e15`. PR: https://github.com/usercardjoke1036991-star/QUATRIVIUM/pull/1. Base: `main`. Sin merge.

| Fase | Commit | Qué quedó | Tests que lo cubren ahora |
| --- | --- | --- | --- |
| 1 | `95a3b21` | Racha solo nivel ≥ 2 a tiempo. Unilevel, padrino, canje y racha exigen alta y L1; si no, al pool. Alta obligatoria. Liquidación con 48 h y premio acotado. Sin oráculo de precio. | `test/soberania-fase1.test.js`, `test/racha.test.js`, `test/alta-registro.test.js`, `test/liquidation.test.js`, `test/peg.test.js`, `forge-test/QuatriviumBlindajes.t.sol` |
| 2 | `db7a952` | Tres admins, quórum 2, pausa solo de préstamos nuevos por 7 días. | Tests de gobierno dentro de `test/security.test.js` (quitar admin 2 de 3, pausa de 7 días, rotación del fundador). |
| 2 A/B/C | `23e4644` | Fundador cobra en la misma transacción. Reserva sin retiro del bote. Gracia del sequencer. | `test/fundador-cobro.test.js`, `test/reserva.test.js`, `test/sequencer-gracia.test.js`, `forge-test/QuatriviumReserva.t.sol` |
| 3 | `54821d6` | Fee de liquidación al pool. Fondo de seguro 5 %. `QuatriviumApk`. Feed obligatorio en 42161. Simulación de 100 préstamos L1. | `test/fase3-seguro-apk.test.js`, `forge-test/QuatriviumFase3.t.sol` |
| 4 | `45153f2` | La app muestra el reparto del alta, el 15 % y el 5 %, la gracia, el aviso de Reserva, avisos locales, Nostr sin mora, ranking y lectura de admins. Sin Expo OTA. | `test/fase4-app.test.js`, `test/screen-copy.test.js` |
| 5 | `6c42f4d` | Seis relés públicos con relevo. APK vacío o caído = «versión no verificada»; hash distinto = aviso fuerte. Capturas de tienda borradas. Ranking determinista desde eventos. Servicios prohibidos fuera del árbol. Escáner en CI. | `test/fase4-app.test.js`, `scripts/check-external-services.mjs` (también dentro de `npm run typecheck`) |
| 6 | `facc8a9` | Fuera el meta-tooling de README, conectores y `.cursor/`. Docs viejas que hablaban de otra app o de un oráculo de precio, borradas. | La misma suite. |
| docs | `cf2575b`, `c13e694` | `HANDOFF.md` y la primera `AUDITORIA.md`. | No cambian contratos. |
| limpieza | `15e45af`, `3661ba8` | Fuera `zk-contracts/`, `Groth16Verifier.sol` y `services/zkService.ts`. Sin ZKP. El PR #1 lo analiza SonarCloud (análisis automático, sin SONAR_TOKEN) en el proyecto `usercardjoke1036991-star_Magno-copia`; el projectKey de `.sonarcloud.properties` y `sonar-project.properties` no se usa. | `test/fase4-app.test.js` |
| arreglos | `60a9654` | Pausa 2 de 3 y 72 h, descanso de 7 días, huella del certificado en `QuatriviumApk`. El tope de 24 h del feed quedó descartado: ese feed no late cada día. | `test/pausa-quorum.test.js`, `test/fase3-seguro-apk.test.js` |
| alta | `960f446`, `708fc24` | Los textos dicen el reparto real. Tests del alta con invitación, sin invitación, invitador inválido y segunda cuenta. Nostr privado sigue oculto. | `test/alta-invitacion.test.js`, `test/alta-registro.test.js` |
| candado y EIP-7702 | `32164f6` … `9ac28b2` | R18, NEW-A..O1 y EIP-7702; detalle en AUDITORIA.md (tabla de hallazgos) | `test/app-lock-kdf.test.js`, `test/lock-errors.test.js`, `test/eip7702-entrada.test.js`, `forge-test/QuatriviumEip7702.t.sol` |
| docs | `034fdba` | N1/O1, harness, corte del fundador | no cambia código |
| contenido del APK | este commit | .easignore, .env.* ignorado, Metro sin pdf/html/yaml/zip/db/psd y blockList de docs, log de polyfills tras __DEV__; docs A1–A5 | `test/apk-contenido.test.js` |

## 5. Números

Medidos en esta rama con `allowUnlimitedContractSize: false`, `evmVersion` Paris en Hardhat y `evm_version = "paris"` más `cbor_metadata = false` en Foundry. El `deployedBytecode` de Forge y el de Hardhat coinciden (mismo hash). Corregir tres comentarios con UTF-8 doble no cambió el bytecode. `QuatriviumCredit`: 23151 bytes, 1425 libres de 24576, sha256 `d07ea902a85e4b00`. `QuatriviumReserva`: 10114 bytes, 14462 libres, sha256 `d05b0fb2254ec6b5`. El harness de prueba: 24356 bytes, 220 libres, sha256 `12015fb27b30b223`. Un pago de 40 generaciones: 1253797 de gas, por debajo de 3 000 000.

Hardhat: 516 pruebas en verde, 0 fallos. Foundry con `FOUNDRY_PROFILE=ci`: 94 pruebas en verde, 0 fallos. Tres invariantes: 256 corridas, 204800 llamadas, 0 reversiones.

Slither 0.11.6, compilación de Hardhat ya hecha, `fail_on: high`: 25 resultados, 0 altos, 0 medios, 15 bajos, 10 optimizaciones. Ninguno es un fallo explotable: los bajos son lecturas sin chequeo de cero, bucles de fama acotados a 40, reentradas benignas o de evento bajo `nonReentrant`, y el aviso a Reserva con gas limitado. Las optimizaciones (constant/immutable) no se aplican para no cambiar el bytecode. `npm audit`: 33 avisos (5 bajos, 27 moderados, 1 alto, 0 críticos) tras fijar `pbkdf2` en 3.1.7. El alto sigue siendo `image-size`: la 2.0.3 rompe el paquete de Android. `npm audit fix` sin filtro sube Hardhat a 2.30 y Expo de parche mayor; no se aplicó. `tmp` está en 0.2.7. Expo, Metro, Hardhat y solc no subieron de versión mayor.

I1: si entre una contraseña que no llega a tiempo y su escritura tardía hay otra nota del mismo registro, se queda el último valor anotado. J1: si esa llegada no se puede releer, se borra la clave cuando el alta se deshizo o cuando el teléfono estaba vacío. K1: la limpieza de una escritura tardía espera una vez a que la escritura en curso anote la contraseña antes de releer, si todavía no pasó esa espera. L1: la clave se toma por turnos, así esa limpieza no pisa un cambio que empezó después, ni una relectura vieja, ni dos cambios a la vez. M1: la generación y la secuencia se anotan junto con la contraseña anterior, así una escritura lenta no la restaura si otra ya se confirmó. M2: el llavero lento, el almacén desconocido y un guardado fallido muestran su propio texto. N1: una contraseña ya cerrada muestra que en este teléfono ya no se cambia. N2: el drenaje de tests espera todas las limpiezas armadas. O1: al restaurar, una contraseña cerrada dice que la solicitud local caducó. M-HANG queda aceptado: si el almacenamiento del dueño del turno se cuelga, los demás cambios de contraseña reciben keychain-timeout hasta que termine. El candado no borra la billetera. Esperas: 30 s, 1 min, 5 min, 15 min, 1 h y luego 24 h. El reloj hacia atrás o un salto mayor que la espera no la acortan. El PIN queda bloqueado a los 10 fallos. El aviso no lee el secreto del teléfono: usa las marcas guardadas, y en demo no se muestra. Un reintento con éxito genera un secreto nuevo y vuelve a sellar el PIN. 9000 vueltas de PBKDF2-SHA256 salen de la medida de sjcl en un Android API 27: 10001 vueltas tardaron 5431,5 ms, así que 9000 quedan cerca de 4,9 s en ese JavaScript. No está medido en un teléfono. Un recibo vale cuando 2 de N RPC coinciden. Si no, el envío sigue pendiente.

## 6. Simulación de impago

Está en `forge-test/QuatriviumFase3.t.sol`, funciones `test_simulacion_5_por_ciento`, `test_simulacion_15_por_ciento` y `test_simulacion_30_por_ciento`. Son 100 préstamos de nivel 1. El nivel 1 es 1 LUSD con `tasaInteresBP` 10000, así que el interés es 1 LUSD (`(monto * tasa) / 10000` en Credit). El fee del test es 500 bp.

El liquidador no devuelve el principal. El fondo de seguro absorbe ese principal y, si no alcanza, baja `totalLiquidity`. No hay premio: el castigo no saca LUSD del sistema. El test lo exige con `assertEq(sistema, esperado)` y `assertEq(totalImpagoCubierto, malos * 1 ether)`. La tabla vieja, en la que el liquidador reponía el principal, ya no vale.

`console2.log` imprime además el delta del pool y el del fondo. Esos dos no están fijados con `assertEq`. No los copies de un informe viejo: si hacen falta, salen de `forge test --match-test test_simulacion -vv`.

## 7. Lo que falta

Orden de prioridad:

1. **Fase 6: hecha en este árbol.** Se borraron los generadores de README, contexto, mapa, visión, memoria y QA, y la carpeta `.cursor/`. `README.md` y `CONTEXTO.md` describen este protocolo. Se dejó, porque un test lo lee y fallaría la suite, este arnés: `scripts/run-full-cyber-audit.sh`, `scripts/zap-health-wsl.sh`, `scripts/fetch-wallet-logos.py`, `scripts/run-slither.mjs`, `scripts/run-slither-wsl.sh`, `scripts/run-snyk.mjs`, `scripts/run-sonar.mjs`, `scripts/scan-mobile.mjs`, `scripts/trivy-lock.sh`, `trivy.yaml`, `.trivyignore`, `slither.config.json`, `sonar-project.properties`, `scripts/patch-i18n-leftovers*.mjs` (el test exige al menos cuatro) y `scripts/linkCredit.cjs`. El projectKey escrito en `sonar-project.properties` y `.sonarcloud.properties` no es el proyecto que analiza el PR #1 (`usercardjoke1036991-star_Magno-copia`). Se borraron `zk-contracts/` y `contracts/Groth16Verifier.sol`: ningún contrato, test ni job de CI los importaba, y `QuatriviumCreditZK` traía pausa, owner y oráculo. `web/` se queda. `services/zkService.ts`, su reexportación, `services/secureStorageService.ts` y `types/zkTypes.ts` se borraron: ninguna pantalla, perfil, ranking ni test los llamaba. La identidad es la dirección de `services/appWallet.ts`.
2. **Abierto, con severidad.** No cambiarlo sin que Jose lo pida.
   - Bajo: una segunda cuenta puede nombrar a la primera y cobrar el 1 apartado si esa ya pagó alta y nivel 1. El costo son los otros 3 LUSD más el interés del nivel 1. No es ganancia. `test/alta-invitacion.test.js`.
   - Bajo: `soltarPadrino` no suelta el 1 si el padre viene vacío o es el mismo deudor (`QuatriviumAlta.sol`). El registro normal no produce ese padre.
   - Bajo: siguen tests que leen texto y hablan de dinero. La lista está en `AUDITORIA.md`, sección «Segunda auditoría». No reescribirlos todavía.
   - Medio, aceptado: `image-size` sigue alto. La 2.0.3 rompe la lectura de PNG al exportar Android. Solo afecta a desarrollo y al empaquetado. `tmp` quedó en 0.2.7. No se subió Expo, Metro, Hardhat ni solc. `handlebars` sigue en 4.7.10. `solidity-coverage` 0.8.17 sigue compilando; el contrato instrumentado no cabe en el gas de despliegue.
   - Medio: el cifrado NIP-17/44 no está implementado. `prepareNostrPayload` devuelve null. No hay pantalla de mensaje privado.
3. **Pendiente antes de dinero real.**
   - Auditoría externa de los contratos. `AUDITORIA.md` la escribieron herramientas de IA, no una firma de auditoría, y no la sustituye.
   - La dirección de fundador debe ser una billetera de varias firmas (Safe) o una billetera física con respaldo. El despliegue exige `CONFIRM_FOUNDER_WALLET=yes`.
4. **Pendiente de Jose, sin tocar el código por nuestra cuenta.**
   - Decisión de Jose: entrada rechaza cuentas con código y llamadas indirectas (`msg.sender == tx.origin` y `code.length == 0`); salida libre en `pagarPrestamo` y `desbloquear`; verificación sin `tx.origin`. Credit en forge (runtime): 23132 bytes, 1444 libres de 24576. Antes de este cambio medía 23127.
   - El enlace de SonarCloud lo cambia el dueño en el panel.
   - `image-size` se queda en la versión que trae Metro. La 2.0.3 no entra.
5. **Pendiente cuando Jose lo ordene,** en este orden. Nada de esto se ha hecho.
   1. Compilar el APK firmado y calcular su SHA-256.
   2. Desplegar en Arbitrum One y escribir las direcciones reales en `constants/deployedAddresses.ts` (`contract`, `reserva`, `fama`, `alta`). No inventarlas.
   3. Publicar la huella del certificado y el hash del archivo en `QuatriviumApk`.
   4. IPFS.
   5. ENS.
6. **Incompleto a propósito en el código actual:**
   - Nostr no abre un websocket ni ofrece mensaje privado: `prepareNostrPayload` devuelve null. La mora sigue bloqueada.
   - El hash del APK instalado no se calcula en el teléfono. Sin registro, la UI dice «versión no verificada».
   - Credit mide 23151 bytes, 1425 libres de 24576. Cualquier lógica nueva en ese contrato puede no caber. Preferir un contrato hermano, como ya se hizo con Apk, Leveling y LoanLadder.
   - Para pasar un admin a un Safe: `node scripts/setup-safe-admin.cjs 0xSafe 0xAdminSaliente`, que da 2 pasos por contrato (quitar y luego añadir), en Credit y en Reserva.
7. La clave que estuvo en el historial (commits `10553d4` y `dc40f15`, archivo `.env.worker.example`) ya fue revocada por Jose. No está en el árbol. No se reescribe la historia y no se copia el valor.

## 8. Riesgos

- 1425 bytes libres en Credit (23151 de 24576). No añadir funciones ahí sin medir `deployedBytecode`.
- Hardhat tiene `allowUnlimitedContractSize: false`. Forge y Hardhat emiten el mismo `deployedBytecode` (Paris, sin CBOR): Credit 23151 bytes, 1425 libres de 24576. Reserva 10114. El harness queda en 24356, con 220 libres.
- Los `require` de texto se borran del bytecode (`revertStrings: strip`). Los tests no pueden usar `revertedWith("mensaje")` para esos revert. Los errores con nombre (`SequencerFeedRequerido`, `SoloFundador`) sí se distinguen.
- La pausa de préstamos nuevos exige 2 de 3 y 72 h. Se levanta sola a los 7 días y luego hay 7 de descanso. No frena pagos ni liquidaciones.
- El pool y el fondo de seguro no tienen retiro. Un error en el reparto no se «arregla» sacando el dinero.
- La liquidación exige `msg.sender == tx.origin` y `code.length == 0`, y prohíbe autoliquidarse. `pagarPrestamo` y `desbloquear` aceptan una cuenta delegada y solo mueven lo de `msg.sender`.
- Direcciones de contrato vacías: la app no opera en mainnet hasta el despliegue.
- Esa clave del historial ya fue revocada. El valor no se escribe en documentos nuevos.
- No usar dinero real sin auditoría externa.

## 9. Cómo continuar

Instalar y probar (no compila APK ni despliega):

```bash
npm ci --ignore-scripts
npm test
# Foundry, perfil de CI (256 corridas de invariante, profundidad 800):
FOUNDRY_PROFILE=ci forge test
npm run typecheck
npm run lint
npm run format:check
```

CI usa Node 22. `typecheck` ya incluye i18n y el escáner de servicios prohibidos.

Despliegue, solo cuando Jose lo autorice, con `PRIVATE_KEY` fuera del repo y `CONFIRM_MAINNET=yes`:

```bash
CONFIRM_MAINNET=yes npm run deploy:arbitrum
```

Eso llama a `scripts/deploy-arbitrum-sovereign.cjs` en la red `arbitrumOne` de `hardhat.config.cjs`. Después hay que escribir las direcciones reales en `constants/deployedAddresses.ts` y publicar el hash del APK ya firmado. Hasta esa orden: no desplegar, no `eas build`, no `expo prebuild`, no gradle.

## 10. Reglas de trabajo con Jose

- Respuestas cortas, en español.
- Él pega el prompt. No adelantes la fase siguiente.
- No merge a `main`. No force-push.
- No toques el repo de Magno.
- No cambies la escalera, las tasas, el alta de 4 LUSD ni los porcentajes cerrados.
- No inventes direcciones.
- No copies secretos del historial a documentos nuevos.
