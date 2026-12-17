# arca-facturador

CLI para registrar clientes y emitirles facturas **A, B, C y E** en ARCA (ex AFIP).

Sin build step: Node ejecuta TypeScript directamente (type stripping nativo,
disponible sin flags desde 22.18).

```bash
npm install
node src/index.ts --help
```

La version de desarrollo esta fijada en `.nvmrc` (Node 26). La leen nvm, fnm y
mise —en mise hace falta `idiomatic_version_file_enable_tools = ["node"]`— y
tambien `actions/setup-node` via `node-version-file: .nvmrc`.

El piso real es el de `engines`: **Node >= 22.18**. Los tests pasan en 22.18,
22.22 y 26.

Hace falta ademas el binario `openssl` en el PATH: con el se genera la clave y
el CSR, y se firma el CMS del ticket de acceso del WSAA.

### macOS

Funciona con el `openssl` que trae el sistema, que no es OpenSSL sino
**LibreSSL**. Verificado sobre LibreSSL 3.3.6 en macOS 26.2 (Apple Silicon):
`genrsa`, `req -new -subj`, `cms -sign -nodetach -outform DER`,
`x509 -modulus`, `rsa -modulus` y `x509 -subject` responden todos, y el CMS
firmado pasa `cms -verify`. No hace falta instalar OpenSSL por Homebrew.

Lo unico que cambia entre las dos implementaciones es como imprimen el subject
del certificado:

```
OpenSSL 3        subject=C=AR, O=X, serialNumber=CUIT 20123456786
LibreSSL 3.3.6   subject= /C=AR/O=X/serialNumber=CUIT 20123456786
```

De ahi sale el CUIT con el que se controla que un certificado no firme por otro
contribuyente, asi que `cuitDeSubject` lee los dos formatos y hay tests para
cada uno.

Si tu openssl no sirve, apunta a otro sin tocar el codigo:

```bash
export ARCA_OPENSSL=/opt/homebrew/opt/openssl@3/bin/openssl
```

## Lo primero que conviene entender

Las facturas A/B/C y las facturas E **no van por el mismo web service**. Son dos
integraciones distintas y esto se nota en todo:

|                        | Facturas A, B, C                  | Factura E (exportación)                  |
|------------------------|-----------------------------------|------------------------------------------|
| Web service            | `WSFEv1`                          | `WSFEXv1`                                |
| Ticket WSAA (`service`)| `wsfe`                            | `wsfex`                                  |
| Método de autorización | `FECAESolicitar`                  | `FEXAuthorize`                           |
| Punto de venta         | tipo **RECE** (FE – Web Services) | tipo **FEEWS** (Comprobantes de Exportación – Web Services) |
| Tipos de comprobante   | 1, 6, 11                          | 19, 20, 21                               |
| IVA                    | discriminado por alícuota         | no hay: la exportación no está alcanzada |

En particular: **el punto de venta de A/B/C no sirve para emitir E**. Hay que dar
de alta dos puntos de venta distintos en ARCA. Es el error más común al empezar.

## Puesta en marcha

### 1. Generar el pedido de certificado

```bash
npm run setup
```

**El certificado va primero, no los datos.** Con el certificado en mano el
wizard consulta el padrón de tu propio CUIT y completa razón social, domicilio
y condición frente al IVA solo, y lista los puntos de venta habilitados en vez
de hacerte adivinar. Antes del certificado solo pide lo que el CSR necesita: el
CUIT y un nombre.

Si todavía no tenés certificado, genera la clave privada y el CSR con el subject
que exige ARCA, guarda lo que tiene y corta — sin certificado no hay nada más
que se pueda averiguar:

```
/C=AR/O=<razón social>/CN=<alias>/serialNumber=CUIT <cuit>
```

Después imprime los pasos a hacer en el sitio de ARCA, que son distintos según
el entorno.

### 2. Subir el CSR y autorizar los servicios

**Homologación** (testing, comprobantes sin validez fiscal) — se hace desde el
autogestor WSASS, pero **primero hay que adherirlo como servicio**:

1. Con tu clave fiscal de **persona física** (no de persona jurídica):
   *Administrador de Relaciones de Clave Fiscal* → *Adherir servicio* →
   ARCA → Servicios interactivos → **WSASS - Autogestión Certificados Homologación**.

   Sin este paso, entrar a la URL de WSASS solo muestra el login y no deja pasar.
2. Entrar al autogestor, desde *Mis Servicios* o directo:
   https://wsass-homo.afip.gob.ar/wsass/portal/main.aspx
3. *Nuevo Certificado* → pegar el CSR → descargar el `.crt`

   El **alias** (*Nombre simbólico del DN*) solo admite **letras y números**:
   ni guiones, ni puntos, ni espacios. El manual no lo documenta pero el
   formulario lo valida (*"El Nombre simbólico del DN sólo puede contener
   números y/o letras"*). Además no puede existir ya para tu CUIT, y los
   certificados creados no se pueden borrar: si te equivocás, creás otro.

   > **Apretá "Crear DN y obtener certificado" una sola vez y esperá.**
   > La página tarda unos segundos y no da ninguna señal de que está
   > trabajando: ni spinner, ni botón deshabilitado. Parece que no tomó el
   > click. Si volvés a apretar, el segundo intento falla con "alias ya
   > existe" y ese error te tapa el certificado que el primero sí generó.
   >
   > Si te pasó: el menú *Certificados* lista los generados, con un enlace
   > *Ver* por cada uno. Si de ahí no sale el PEM, usá *Agregar certificado a
   > alias* con el **mismo CSR** — genera otro certificado para el alias
   > existente sin tocar la clave privada.
4. *Crear autorización a servicio* → autorizar **`wsfe`**, **`wsfex`** y
   **`ws_sr_constancia_inscripcion`** para ese alias. Son tres, una por vez.

En homologación no hace falta tocar el *Administrador de Relaciones* para `wsfe`
y `wsfex`: la autorización de esos dos servicios se hace dentro de WSASS, en
*Autorizar Servicio*.

**En homologación no hace falta dar de alta puntos de venta.** `FEParamGetPtosVenta`
devuelve "Sin Resultados" y `FEXGetPARAM_PtoVenta` una lista vacía, pero los dos
servicios aceptan igual cualquier número: pedir la última numeración autorizada
sobre un punto sin registrar devuelve `0` en vez de rechazar, tanto en WSFEv1
como en WSFEX. Usá `1` para ambos y la numeración arranca en 1.

En producción sí hay que darlos de alta, y son de dos tipos distintos.

**Producción** (comprobantes reales):

1. ARCA con clave fiscal → *Administración de Certificados Digitales* →
   *Agregar alias* → subir el `.csr` → descargar el `.crt`

   El archivo vive en un directorio oculto. En el selector de archivos de GTK,
   **Ctrl+H** muestra los ocultos y **Ctrl+L** deja pegar la ruta. Subí el
   `.csr`; el `.key` es la clave privada y no sale de la máquina.
2. ARCA con clave fiscal → *Administrador de Relaciones de Clave Fiscal* →
   *Nueva Relación* → **BUSCAR** → **ARCA** → **WebServices**, y autorizar tres
   servicios, con **representante = el alias del certificado** en cada uno:

   | id | para |
   |---|---|
   | `wsfe` | facturas A/B/C |
   | `wsfex` | facturas E |
   | `ws_sr_constancia_inscripcion` | padrón (opcional) |

   > **Elegilos por el `id` del HTML, no por el nombre.** Las etiquetas de esa
   > lista no coinciden con las del [catálogo de ARCA](https://www.arca.gob.ar/ws/documentacion/catalogo.asp).
   > El de padrón aparece como *"Consulta de constancia de inscripción"* y no
   > dice "padrón" en el título, mientras que *"Consulta a Padrón A4 / A10 /
   > A13"* son otros servicios. Parado en esa lista, en la consola del
   > navegador:
   >
   > ```js
   > console.table([...document.querySelectorAll('[id]')]
   >   .filter(e => ['wsfe','wsfex','ws_sr_constancia_inscripcion'].includes(e.id))
   >   .map(e => ({ id: e.id, texto: e.closest('tr,li,div').innerText.trim() })));
   > ```

   Si falta la relación, el WSAA **igual entrega el ticket** y la llamada falla
   después: el síntoma no apunta a este paso.
3. Dar de alta los puntos de venta en *Administración de Puntos de Venta y
   Domicilios*. En el selector **Sistema**:

   | valor | etiqueta | para |
   |---|---|---|
   | `RAW` | RECE para aplicativo y web services | facturas A/B/C |
   | `FEEWS` | Comprobantes de Exportacion - Web Services | facturas E |

   Cuidado con `FEERCEL` ("Comprobantes de Exportacion - **Factura en Linea**"),
   que se parece pero es Comprobantes en Línea.

   > **El punto de venta es por sistema de emisión.** El que usás en
   > *Comprobantes en Línea* no sirve acá: WSFEX lo rechaza con el código 1607
   > (*"no esta dado de alta como punto de venta de 'Comprobantes de
   > Exportación - Web Services'"*). Hace falta uno nuevo, y su numeración
   > arranca en 1 — la serie de RCEL sigue por su lado.
   >
   > El punto de venta se asocia a un domicilio, que es el que se imprime en la
   > factura: si te mudaste, actualizalo en ARCA **antes** de darlo de alta.
4. Verificar contra el servicio, no contra la pantalla de ARCA:

   ```bash
   npm run arca -- --entorno produccion estado
   ```

   Pide el ticket al WSAA y hace consultas autenticadas. La activación suele ser
   inmediata, pero ARCA admite hasta 24 h.

### 3. Completar el setup y verificar

Con el `.crt` guardado, corré `npm run setup` otra vez: ahora sí consulta el
padrón y completa el resto.

```bash
npm run estado
```

Chequea conectividad con los dos web services, pide el ticket de acceso de cada
uno, lista los puntos de venta habilitados y muestra la última numeración
autorizada. Si algo está mal, acá se ve.

## Uso

Sin argumentos abre un menú interactivo con todo:

```bash
npm start
```

```
Perez Juan Carlos · CUIT 20123456786   homologacion
? Que querés hacer?
❯ Emitir una factura
  Ver comprobantes emitidos
  Generar el PDF de un comprobante
 ──────────────
  Clientes
  Consultar un CUIT en el padrón
 ──────────────
  Estado de la conexión con ARCA
  Tablas de referencia de ARCA
  Cotización de una moneda
 ──────────────
  Cambiar de entorno (ahora: homologacion)
  Configuración
 ──────────────
  Salir
```

Cada opción llama al mismo comando que existe suelto, así que no hay dos caminos
que mantener. El menú vuelve a la lista después de cada acción, y un error no lo
voltea: lo muestra y sigue. Si todavía no hay configuración, arranca el setup
directamente.

El **entorno se cambia desde adentro**, porque en una sesión interactiva no hay
forma de pasar `--entorno` y emitir en el ambiente equivocado es el error que
más caro sale.

### Comandos sueltos

Hay atajos en `package.json` para los comandos de uso diario:

```bash
npm start               # menú interactivo
npm run setup           # configura emisor, certificado y puntos de venta
npm run emisor          # refresca tus datos desde el padron (mudanza, etc.)
npm run estado          # verifica conexion, ticket, puntos de venta, numeracion
npm run emitir          # emite una factura (interactivo)
npm run clientes        # lista los clientes
npm run cliente:add     # agrega un cliente
npm run comprobantes    # historial de comprobantes emitidos
npm run params          # lista las tablas de referencia de ARCA
npm run cotizacion DOL  # cotizacion de una moneda
```

**Los argumentos extra van despues de `--`**, que es como npm separa los suyos
de los del script:

```bash
npm run emitir -- -c acme -t E
npm run emitir -- -c juan -t B -f 05/10/2026
npm run comprobantes -- --limite 5
npm run params -- paises
```

Para cualquier comando que no tenga atajo, `npm run arca` es la entrada generica:

```bash
npm run arca -- cliente show acme
npm run arca -- consultar -t E -p 3 -n 7
npm run arca -- comprobantes show homologacion-19-3-7 --json
npm run arca -- --entorno produccion estado
npm run arca -- --help
```

### Sin el prefijo `npm run`

Si lo vas a usar seguido, `npm link` instala el comando `arca` global y te saca
el `--` de encima:

```bash
npm link
arca emitir -c acme -t E
arca --entorno produccion estado
```

Tambien se puede invocar el archivo directamente (tiene shebang):

```bash
./src/index.ts emitir -c acme -t E
```

### Repetir una factura

La segunda factura a un mismo cliente arranca con los datos de la anterior.
No hay plantillas que mantener: cada comprobante se guarda con la solicitud tal
como se envió, así que **la factura anterior es la plantilla de la siguiente**, y
lo que se repite es exactamente lo que ARCA autorizó.

Se proponen como default el tipo de exportación, la moneda, la forma de pago,
los incoterms, el idioma, el concepto y las observaciones. Con los ítems hay
tres caminos:

```
Items de la factura anterior
❯ Usarlos tal cual
  Usarlos pero revisar cada uno
  Cargar de cero
```

*Revisar cada uno* recorre los ítems con sus valores anteriores como default
—dejás la descripción, cambiás el precio— y permite agregar nuevos al final.
Vaciar una descripción quita ese ítem.

### Cobro en moneda extranjera

Si la factura E se cobra en la misma moneda en que está emitida —te acreditan
los dólares, no su conversión a pesos— eso se informa con `CanMisMonExt="S"`.
El CLI lo pregunta al emitir:

```
? Como te van a pagar esta factura?
❯ En DOL, a una cuenta en esa moneda
  Convertido a pesos
```

Con `"S"` **la cotización deja de ser obligatoria** (validación 1602): se puede
dejar vacía y el comprobante no la informa. Se sigue ofreciendo porque ARCA la
publica y el comprobante oficial la muestra, pero ya no bloquea.

Solo aplica a la factura E en moneda distinta de PES: en pesos, y en las notas
de crédito y débito, el campo no debe informarse (1605).

**La cotización nunca se arrastra**: cambia todos los días y se vuelve a pedir a
ARCA en cada emisión. Si no hay facturas previas en el entorno actual, se usan
las del otro (es solo prefill, no numeración) y el CLI aclara de dónde salieron.

### Si cambian tus datos

La razón social, el domicilio y la condición frente al IVA se imprimen en el
comprobante por la RG 1415, pero **no viajan a ningún web service**: ARCA ya los
tiene de tu inscripción y no los asocia al comprobante. Si cambian —una
mudanza—, hay que actualizarlos acá:

```bash
npm run emisor
```

Consulta el padrón, propone lo que ARCA tiene registrado, muestra qué cambia y
pide confirmación antes de guardar:

```
Cambios
  Domicilio comercial   San Martin 500 - Bariloche  →  Calle Nueva 100 - Bariloche
```

**Los comprobantes ya emitidos no cambian.** Cada uno guarda una copia de los
datos del emisor al momento de emitir, así que volver a generar su PDF lo
imprime como salió entonces y no con los datos de hoy. Los emitidos antes de que
esa copia existiera caen a la configuración actual, y el comando lo avisa al
generarlos.

> Si además das de alta un punto de venta, hacelo **después** de actualizar el
> domicilio en ARCA: el punto de venta se asocia a uno, y es el que se imprime.

### Entornos

**Qué se comparte y qué no.** Los datos del emisor (CUIT, razón social,
domicilio) se cargan una sola vez y valen para los dos entornos. El certificado,
la clave privada y los puntos de venta **no**: ARCA emite un certificado por
entorno y el de testing no sirve en producción, así que se guardan por separado.

Por eso `setup` configura un entorno a la vez y deja el otro intacto:

```bash
npm run setup                              # pregunta cuál configurar
npm run arca -- --entorno produccion setup # configura producción directamente
```

Si pedís un entorno que todavía no configuraste, el CLI se niega y te lo dice,
en vez de usar el certificado del otro:

```
✗ No hay certificado configurado para produccion.
  Cada entorno usa el suyo: el de testing no sirve en produccion ni al reves.
  Corre `arca setup --entorno produccion` para configurarlo.
```

Por defecto se usa el entorno de la configuración. Se puede forzar por comando:

```bash
node src/index.ts --entorno produccion emitir -c acme -t E
ARCA_ENTORNO=produccion node src/index.ts estado
```

Producción pide confirmación explícita antes de solicitar el CAE y se marca en
rojo en pantalla. Los datos de los dos entornos se guardan por separado: las
numeraciones nunca se mezclan.

### Perfiles: más de un emisor

Un perfil es un emisor: un CUIT con su certificado, sus puntos de venta, su
numeración, sus comprobantes y sus clientes. Entre perfiles no se comparte nada
—repetir la carga de un cliente es barato, mezclar dos contribuyentes no tiene
arreglo.

```bash
npm run arca -- perfil list              # los configurados; el activo va con *
npm run arca -- perfil add laura         # crea el perfil y corre el setup
npm run arca -- perfil use laura         # lo deja activo para las próximas corridas
npm run arca -- --perfil default estado  # una sola corrida, sin cambiar el activo
```

Cada emisor necesita **su propio** certificado de ARCA, sus propias relaciones
de clave fiscal (`wsfe`, `wsfex`, `ws_sr_constancia_inscripcion`) y sus propios
puntos de venta. No se puede reusar nada del otro CUIT.

El perfil no puede salir de `config.json`, porque hace falta saberlo para
elegir cuál `config.json` leer. Sale de `--perfil`, de `ARCA_PERFIL` o de
`perfil.json`, en ese orden. Con más de un perfil configurado, el menú muestra
cuál está activo junto al entorno y permite cambiarlo.

**El certificado lo dicta el perfil, y se verifica.** Antes de pedir un ticket
al WSAA se compara el CUIT del `serialNumber` del certificado contra el CUIT que
va a facturar. Si no coinciden, el comando corta sin enviar nada:

```
✗ El certificado no es del emisor del perfil "laura".

  Certificado  /home/u/.config/arca-facturador/certs/produccion.crt
               emitido para el CUIT 20123456786
  Emisor       CUIT 27111111114
```

El control está en `wsaa.obtenerTicket`, que es el único lugar por el que pasa
todo lo que habla con ARCA, y se corre **antes** de mirar el ticket cacheado: un
ticket obtenido con el certificado equivocado no se reusa. Falla cerrada —un
certificado del que no se puede leer el CUIT tampoco se acepta, porque "no se
pudo verificar" no es lo mismo que "está bien".

## Dónde quedan los datos

```
~/.config/arca-facturador/
  config.json                  # emisor (comun) + certificado y puntos de venta POR ENTORNO
  certs/                       # claves privadas, CSR y certificados (chmod 600)
  perfil.json                  # cual perfil esta activo
  perfiles/<id>/               # otro emisor: su config.json y sus certs/

~/.local/share/arca-facturador/
  clientes.json                # compartido entre entornos, NO entre perfiles
  homologacion/
    comprobantes.json          # cada comprobante con su CAE, request y respuesta crudos
    ta-wsfe.json               # ticket de acceso cacheado (vale 12 h)
    ta-wsfex.json
    wsfex-ultimo-id.json
  produccion/
    ...
  perfiles/<id>/               # lo mismo, para el otro emisor
```

El perfil por defecto vive en la raíz y no en `perfiles/`, para que una
instalación anterior a los perfiles siga encontrando sus datos donde los dejó.

`comprobantes.json` guarda el request y la respuesta completos de ARCA para cada
comprobante. Es el respaldo ante una inspección: no lo borres.

## Detalles de implementación que importan

**`CondicionIVAReceptorId` es obligatorio** en A/B/C por la RG 5616 (validación
10246 rechaza el comprobante si falta). Se toma de la ficha del cliente, así que
cargalo bien al darlo de alta.

**Los importes se calculan en enteros**, no en punto flotante. ARCA valida que
`ImpTotal = ImpTotConc + ImpNeto + ImpOpEx + ImpTrib + ImpIVA` (10048) y tolera
un error del 0.01%, pero apoyarse en esa tolerancia es pedir problemas.

**El orden de los tags XML no es decorativo.** Los `.asmx` de ARCA validan contra
un `xsd:sequence`; un campo fuera de lugar produce un error genérico y
desorientador. Hay tests que fijan el orden de `FECAEDetRequest` y de `<Cmp>`.

**El ticket de acceso se cachea.** El WSAA rechaza pedir un TA nuevo mientras el
anterior siga vigente ("El CEE ya posee un TA válido..."), así que solo se
renueva a 10 minutos del vencimiento.

**`Cmp.Id` de WSFEX se guarda antes de enviar.** Si se corta la conexión después
de mandar el request, reenviar el *mismo* Id es lo que permite recuperar el CAE
ya otorgado en vez de duplicar el comprobante — el WS responde `Reproceso="S"`.

**WSFEX valida antes de salir a la red.** `validarSolicitudFex` implementa las
reglas del manual (permisos de embarque según tipo de exportación, fecha de pago
obligatoria en servicios, incoterms en bienes, largos máximos) para que los
errores aparezcan con el código del manual y no después de un viaje a ARCA.

**Los servidores de producción obligan a fijar los cifrados TLS.** Negocian DHE
con un grupo de 1024 bits, que OpenSSL 3 rechaza por su nivel de seguridad por
defecto:

```
ERR_SSL_DH_KEY_TOO_SMALL ... tls_process_ske_dhe:dh key too small
```

Los mismos servidores soportan ECDHE sobre P-256, así que `src/tls.ts` restringe
la lista a `ECDHE` en vez de bajar el nivel con `@SECLEVEL=1`: la conexión
conserva forward secrecy y no se habilita ningún cifrado débil. Excluir sólo DHE
no alcanza — el cifrado lo elige el servidor y se queda con RSA estático, que es
peor. Homologación no tiene este problema.

## Padrón: no tipear la condición frente al IVA

ARCA expone la constancia de inscripción de cualquier CUIT por web service
(`ws_sr_constancia_inscripcion`, antes `ws_sr_padron_a5` — el nombre viejo está
deprecado pero el endpoint es el mismo). Devuelve razón social, domicilio
fiscal, estado de la clave e impuestos inscriptos.

De ahí se deduce la condición frente al IVA, que es el dato que la RG 5616
volvió obligatorio en cada comprobante y cuyo error hace que ARCA lo rechace
(validaciones 10243 y 10246):

| Padrón                      | Condición                | `CondicionIVAReceptorId` |
|-----------------------------|--------------------------|--------------------------|
| impuesto 30 (IVA)           | Responsable Inscripto    | 1                        |
| impuesto 32 (IVA exento)    | IVA Sujeto Exento        | 4                        |
| monotributo / impuesto 20   | Responsable Monotributo  | 6                        |
| ninguno de los anteriores   | Consumidor Final         | 5                        |

```bash
npm run arca -- padron 30711111118
```

`cliente add` lo consulta solo cuando el documento es un CUIT, y propone la
condición y el domicilio que vienen del padrón. Si el servicio no está
autorizado o ARCA no responde, avisa y sigue cargando a mano: nunca bloquea el
alta.

Requiere autorizar **`ws_sr_constancia_inscripcion`** en el Administrador de
Relaciones, igual que `wsfe` y `wsfex`.

> **En homologación el padrón no sirve para datos reales.** ARCA lo carga con un
> set acotado de CUITs ficticios, y varios de ellos tienen datos incompletos, así
> que fallan con mensajes propios (*"No existe persona con ese Id"*, *"No es
> posible calcular el id AT"*, *"Domicilio Incompleto"*). Ninguno indica un
> problema de configuración; el CLI los traduce y lo aclara.
>
> Para probar que la integración anda, usá **`30202020204`**, que sí devuelve
> una constancia completa. En producción el padrón responde con datos reales.

## PDF de la factura

Cada emisión genera el PDF automáticamente, con el nombre
`Factura_<AAAAMMDD>_<CLIENTE>.pdf`:

```
Factura_20261006_ACME-Soluciones-S-A.pdf
Factura_20261006_Nandus-Northwind-Traders-LLC.pdf
```

El nombre del cliente va sin acentos, sin comillas y sin espacios; la puntuación
interna colapsa a guión, que separa palabras sin pisar el guión bajo que separa
los campos.

Si **otro** comprobante produciría el mismo nombre —dos facturas al mismo cliente
el mismo día— se le agrega el número: es un documento fiscal y pisarlo en
silencio no es opción. Esa decisión se toma mirando el historial, no si el
archivo existe, así que regenerar el PDF de una factura sobrescribe el suyo en
vez de ir dejando copias.

Se guardan en la carpeta configurada (`~/Documents/Facturas` por defecto).
Para regenerar uno:

```bash
npm run arca -- pdf                       # el último emitido
npm run arca -- pdf homologacion-19-3-7   # uno puntual
npm run arca -- pdf -s /tmp               # a otra carpeta
```

### Formato de la factura E

La representación impresa de la factura E sigue el formato que emite
*Comprobantes en Línea*, con las etiquetas tomadas literalmente de comprobantes
oficiales en español y en inglés. No es capricho: el comprobante lo reciben
bancos, contadores y la contraparte del exterior, que ya conocen ese formato, y
uno que se ve distinto genera preguntas aunque sea igual de válido.

Se emite en el idioma del comprobante (`Idioma_cbte`), incluido el separador
decimal: coma en español, punto en inglés. El portugués usa el mismo formato con
traducción propia, porque no tuve un comprobante oficial para copiar.

Resuelve contra las tablas de ARCA lo que el comprobante muestra como texto y no
como código: la moneda (`USD - Dólar Estadounidense`), el CUIT país
(`55000002126 (ESTADOS UNIDOS - Persona Jurídica)`), el destino y la unidad de
medida.

Las facturas A, B y C conservan el formato propio, con IVA discriminado por
alícuota y código de barras.

### Ejemplares

El PDF sale con tres páginas, como *Comprobantes en Línea*. En la factura E las
etiquetas siguen el idioma del comprobante:

| idioma | páginas |
|--------|---------|
| español | ORIGINAL · DUPLICADO · COPIA |
| inglés  | ORIGINAL · DUPLICATE · COPY |

Estrictamente alcanzaría con el original: el art. 14 de la RG 1415 exige dos
ejemplares, pero su último párrafo exime de imprimir el duplicado a quien lo
almacena electrónicamente, que es el caso de la factura electrónica. Se emiten
los tres igual porque el comprobante suele presentarse ante terceros —bancos,
contadores— que esperan el formato completo de ARCA.

Para una sola página:

```bash
npm run arca -- pdf --solo-original
```

El PDF incluye lo que exige la representación impresa:

- **Código QR** de la [RG 4892](https://www.afip.gob.ar/fe/qr/documentos/QRespecificaciones.pdf),
  con el JSON en base64 según la especificación oficial.
- **Código de barras** Interleaved 2 of 5 de la RG 1702: CUIT + tipo + punto de
  venta + CAE + vencimiento + dígito verificador, 40 dígitos.
- Datos del emisor y del receptor, desglose de IVA por alícuota, CAE y su
  vencimiento. En factura E, además, tipo de exportación, país de destino,
  incoterms y la cotización aplicada.

Los datos del emisor que exige la RG 1415 (condición frente al IVA, Ingresos
Brutos, inicio de actividades) se cargan en `arca setup`. Si falta alguno, el
PDF se genera igual y el CLI avisa cuál.

## Qué no hace

- **Notas de crédito y débito**: la plomería está (`armarCmp` soporta tipos 20 y
  21 y los comprobantes asociados), pero no hay comando. Falta el flujo de
  elegir el comprobante a anular.
- **CAEA** (autorización anticipada), **tributos en factura E**, y **percepciones
  por ítem** en A/B/C.
- **Facturas M**, comprobantes de bienes usados, seguros de caución.

## Desarrollo

```bash
npm test          # 129 tests: importes, XML, validaciones, config, PDF y padrón
npm run typecheck
npm run check     # las dos cosas
```

Los tests no tocan la red. Para probar el transporte contra ARCA real, `estado`
usa `FEDummy`/`FEXDummy`, que no requieren certificado.

## Fuentes

Los campos, validaciones y códigos de error salen de los manuales oficiales:

- [WSFEv1 — Manual para el desarrollador RG 4291, v4.7](https://www.arca.gob.ar/ws/documentacion/manuales/manual-desarrollador-ARCA-COMPG.pdf)
- [WSFEX — Manual para el desarrollador, v3.1.1](https://arca.gob.ar/ws/documentacion/manuales/WSFEX-Manualparaeldesarrollador_V3.1.1_ARCA.pdf)
- [Índice de web services de facturación electrónica](https://www.arca.gob.ar/fe/ayuda/webservice.asp)
