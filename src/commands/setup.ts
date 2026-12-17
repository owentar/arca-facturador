import { input, select, confirm } from '@inquirer/prompts';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import {
  CONFIG_DEFAULT,
  PERFIL_DEFAULT,
  configDe,
  dirCerts,
  dirConfig,
  existeConfig,
  guardarConfig,
  leerConfig,
  perfilActual,
} from '../config.ts';
import { pedirDatosEmisor, traerDelPadron } from './emisor.ts';
import { cuitDeCertificado, verificarCuitDelCertificado } from '../cert.ts';
import { openssl } from '../openssl.ts';
import * as fev1 from '../wsfev1.ts';
import * as fex from '../wsfex.ts';
import { c, titulo, campo, exito, aviso, tabla } from '../ui.ts';
import { numerosDePuntoVenta, puntoDeVentaDeBaja } from '../tables.ts';
import type { Config, Entorno } from '../types.ts';

/**
 * Wizard de configuracion.
 *
 * El orden importa: primero el certificado y despues los datos. Con el
 * certificado en mano se puede consultar el padron del propio CUIT y traer
 * razon social, domicilio y condicion frente al IVA, en vez de hacerlos tipear;
 * y se pueden listar los puntos de venta habilitados en vez de adivinarlos.
 *
 * Lo unico que se pide antes del certificado es lo que el CSR necesita: el CUIT
 * (va en serialNumber con el prefijo literal "CUIT ") y un nombre para el campo
 * O. Si todavia no hay certificado, el wizard genera el pedido, guarda lo que
 * tiene y corta: sin certificado no hay nada mas que se pueda averiguar.
 */
export async function cmdSetup(opciones: { entorno?: string } = {}): Promise<void> {
  titulo('Configuracion de arca-facturador');

  const previa: Config = existeConfig() ? leerConfig() : CONFIG_DEFAULT;
  if (existeConfig()) {
    aviso(`Ya hay una configuracion en ${c.dim(dirConfig())}. Enter deja cada valor como esta.`);
  }

  // --- 1. Entorno ---------------------------------------------------------
  const entorno: Entorno =
    opciones.entorno === 'produccion' || opciones.entorno === 'prod'
      ? 'produccion'
      : opciones.entorno === 'homologacion' || opciones.entorno === 'homo'
        ? 'homologacion'
        : await select<Entorno>({
            message: 'Que entorno vas a configurar ahora?',
            default: previa.entorno,
            choices: [
              { name: 'homologacion (testing — comprobantes sin validez fiscal)', value: 'homologacion' },
              { name: 'produccion (comprobantes reales)', value: 'produccion' },
            ],
          });

  const previaEnt = configDe(previa, entorno);
  const otro: Entorno = entorno === 'homologacion' ? 'produccion' : 'homologacion';
  if (configDe(previa, otro).certPath) {
    console.log(c.dim(`  (la configuracion de ${otro} queda como esta)`));
  }

  // --- 2. CUIT ------------------------------------------------------------
  const cuit = (
    await input({
      message: 'CUIT del emisor (11 digitos, sin guiones)',
      default: previa.cuit || undefined,
      validate: (v) => (/^\d{11}$/.test(v.trim()) ? true : 'Tienen que ser 11 digitos numericos'),
    })
  ).trim();

  // --- 3. Certificado -----------------------------------------------------
  titulo('Certificado digital');
  console.log(c.dim('  Va primero: con el certificado se consulta el padrón y se completa el resto solo.\n'));

  // El default mira tambien el disco, no solo la config: haber bajado el .crt de
  // ARCA y todavia no tenerlo anotado es justo el estado en que se vuelve aca, y
  // arrancar en "no" manda a generar otro CSR sin necesidad.
  const certConocido = certExistente(previaEnt.certPath, entorno);
  if (certConocido) console.log(c.dim(`  Encontre ${certConocido}`));

  const tieneCert = await confirm({
    message: `Ya tenes el certificado (.crt) de ${entorno} que emitio ARCA y su clave privada?`,
    default: Boolean(certConocido),
  });

  if (!tieneCert) {
    await flujoSinCertificado(previa, entorno, cuit);
    return;
  }

  const keyPath = (
    await input({
      message: 'Ruta a la clave privada (.key)',
      default: previaEnt.keyPath || join(dirCerts(), `${entorno}.key`),
      validate: (v) => (existsSync(v.trim()) ? true : 'No encuentro ese archivo'),
    })
  ).trim();
  const certPath = (
    await input({
      message: 'Ruta al certificado emitido por ARCA (.crt / .pem)',
      default: certConocido ?? join(dirCerts(), `${entorno}.crt`),
      validate: (v) => (existsSync(v.trim()) ? true : 'No encuentro ese archivo'),
    })
  ).trim();
  verificarParCertClave(certPath, keyPath);
  // Mejor que salte al tipear la ruta que al pedir el CAE. Es el control que
  // impide configurar un perfil con el certificado de otro emisor.
  verificarCuitDelCertificado(certPath, cuit, perfilActual());

  // Config parcial, suficiente para hablar con ARCA.
  let config: Config = {
    ...previa,
    entorno,
    cuit,
    entornos: { ...previa.entornos, [entorno]: { ...previaEnt, certPath, keyPath } },
  };

  // --- 4. Padron ----------------------------------------------------------
  titulo('Datos del emisor');
  const datos = await traerDelPadron(config, entorno, cuit);

  const emisorNuevo = await pedirDatosEmisor(previa, datos);

  const dirPdf = (await input({ message: 'Carpeta donde guardar los PDF', default: previa.dirPdf })).trim();

  config = {
    ...config,
    ...emisorNuevo,
    dirPdf: dirPdf || previa.dirPdf,
  };

  // --- 5. Puntos de venta -------------------------------------------------
  titulo('Puntos de venta');
  const ptoVtaFe = await elegirPuntoVenta(config, entorno, 'wsfev1', previaEnt.ptoVtaFe);
  const ptoVtaFex = await elegirPuntoVenta(config, entorno, 'wsfex', previaEnt.ptoVtaFex);
  config.entornos[entorno].ptoVtaFe = ptoVtaFe;
  config.entornos[entorno].ptoVtaFex = ptoVtaFex;

  guardarConfig(config);

  titulo('Listo');
  exito(`Configuracion guardada en ${dirConfig()}/config.json`);
  campo('CUIT', config.cuit);
  campo('Entorno configurado', entorno);
  campo('Certificado', certPath);
  campo('Pto vta A/B/C', ptoVtaFe ?? '(sin configurar)');
  campo('Pto vta E', ptoVtaFex ?? '(sin configurar)');
  console.log(`\nProximo paso: ${c.bold(`arca${banderaPerfil()} estado --entorno ${entorno}`)} para verificar todo.`);
  console.log(
    c.dim(`Para configurar ${otro} mas adelante: \`arca${banderaPerfil()} setup --entorno ${otro}\``),
  );
}

/**
 * Sin certificado no se puede averiguar nada mas, asi que se genera el pedido,
 * se guarda lo poco que hay y se corta con las instrucciones.
 */
async function flujoSinCertificado(previa: Config, entorno: Entorno, cuit: string): Promise<void> {
  const generar = await confirm({
    message: 'Genero ahora la clave privada y el pedido de certificado (CSR)?',
    default: true,
  });
  if (!generar) {
    aviso(
      `Sin certificado no se puede autenticar. Corre \`arca${banderaPerfil()} setup\` de nuevo cuando lo tengas.`,
    );
    return;
  }

  // El CSR necesita un nombre para el campo O. Todavia no se puede consultar el
  // padron (justamente porque falta el certificado), asi que se pide.
  const razonSocial = (
    await input({
      message: 'Razon social / nombre del emisor (va en el CSR)',
      default: previa.razonSocial || undefined,
      validate: (v) => (v.trim().length > 0 ? true : 'No puede estar vacio'),
    })
  ).trim();

  // WSASS rechaza el alias con "El Nombre simbolico del DN solo puede contener
  // numeros y/o letras". La restriccion no figura en el manual, pero el
  // formulario la aplica: ni guiones, ni puntos, ni espacios. El CN del CSR se
  // mantiene igual al alias para que coincidan en los dos lados.
  const alias = (
    await input({
      message: 'Alias del certificado (CN). Solo letras y numeros, sin guiones ni espacios',
      default: `facturador${entorno === 'produccion' ? 'Prod' : 'Homo'}`,
      validate: (v) => {
        const a = v.trim();
        if (!/^[A-Za-z0-9]+$/.test(a)) {
          return 'WSASS solo acepta letras y numeros: sin guiones, puntos, espacios ni acentos';
        }
        if (a.length < 3 || a.length > 40) return 'Entre 3 y 40 caracteres';
        return true;
      },
    })
  ).trim();

  const { keyPath, csrPath } = generarClaveYCsr({ cuit, razonSocial, alias, entorno });
  const certPath = join(dirCerts(), `${entorno}.crt`);

  const previaEnt = configDe(previa, entorno);
  guardarConfig({
    ...previa,
    entorno,
    cuit,
    razonSocial,
    entornos: { ...previa.entornos, [entorno]: { ...previaEnt, keyPath, certPath: '' } },
  });

  imprimirInstruccionesCsr(csrPath, certPath, entorno, alias);
  console.log(
    `\n  ${c.bold(`Cuando tengas el .crt guardado, volvé a correr \`arca${banderaPerfil()} setup\`.`)}\n` +
      c.dim('  El resto de los datos se completan solos desde el padrón de ARCA.'),
  );
}



/** El codigo con que ARCA dice "la consulta no devolvio filas". */
const SIN_RESULTADOS = 602;

function esSinResultados(e: unknown): boolean {
  if (e instanceof fev1.ArcaRechazo) return e.errores.some((x) => x.codigo === SIN_RESULTADOS);
  if (e instanceof fex.FexRechazo) return e.codigo === SIN_RESULTADOS;
  return false;
}

function textoDeError(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Lista los puntos de venta habilitados y deja elegir, en vez de hacerlos
 * tipear a ciegas. Si el servicio no responde, se cae al ingreso manual.
 */
async function elegirPuntoVenta(
  config: Config,
  entorno: Entorno,
  servicio: 'wsfev1' | 'wsfex',
  previo: number | null,
): Promise<number | null> {
  const etiqueta = servicio === 'wsfev1' ? 'facturas A/B/C' : 'facturas E';
  // Etiquetas tal como las lista el selector "Sistema" del alta de puntos de venta.
  const tipoRequerido =
    servicio === 'wsfev1'
      ? 'RAW — "RECE para aplicativo y web services"'
      : 'FEEWS — "Comprobantes de Exportacion - Web Services"';

  let filas: Record<string, unknown>[] = [];
  try {
    filas =
      servicio === 'wsfev1'
        ? await fev1.tablaParametros({ config, entorno }, 'FEParamGetPtosVenta')
        : await fex.tablaParametros({ config, entorno }, 'FEXGetPARAM_PtoVenta');
  } catch (e) {
    // "Sin Resultados" no es una falla: es como ARCA contesta que no hay
    // ninguno dado de alta. Avisarlo como error hace pensar que la conexion o
    // la autorizacion del servicio estan mal, que es justo lo que no pasa.
    if (!esSinResultados(e)) {
      // El mensaje de ARCA viene en las lineas siguientes al encabezado, asi
      // que se muestra entero en vez de quedarse con la primera.
      aviso(`No pude listar los puntos de venta de ${etiqueta}:\n  ${textoDeError(e).replace(/\n/g, '\n  ')}`);
    }
  }

  const activos = filas.filter((f) => !puntoDeVentaDeBaja(f));
  const numeros = numerosDePuntoVenta(activos);

  // Si ARCA devolvio filas pero no se les pudo leer el numero, conviene el
  // ingreso manual antes que ofrecer una lista vacia sobre una tabla con datos.
  if (activos.length === 0 || numeros.length === 0) {
    if (entorno === 'homologacion') {
      // En homologacion no se dan de alta puntos de venta y los dos servicios
      // aceptan cualquier numero; verificado pidiendo FECompUltimoAutorizado y
      // FEXGetLast_CMP sobre puntos sin registrar, que responden 0 en vez de
      // rechazar.
      console.log(
        c.dim(
          `  En homologación no se dan de alta puntos de venta: ARCA acepta cualquier\n` +
            `  número y la numeración arranca en 1. Dejá el que viene por defecto.`,
        ),
      );
    } else if (activos.length > 0) {
      // ARCA devolvio filas pero no se les pudo leer el numero: se muestran
      // igual, porque el dato esta y lo puede copiar a mano.
      console.log(c.dim(`  Habilitados para ${etiqueta}:`));
      tabla(activos);
      aviso('No pude interpretar el numero de estas filas; copialo a mano.');
    } else {
      console.log(c.dim(`  No hay puntos de venta de ${etiqueta} habilitados (tipo ${tipoRequerido}).`));
      console.log(c.dim(`  Dalos de alta en "Administración de Puntos de Venta y Domicilios".`));
      console.log(
        c.dim(
          `  Ojo: el punto de venta es por sistema de emisión. El que usás en Comprobantes\n` +
            `  en Línea no sirve acá (1607): hace falta uno nuevo del tipo ${tipoRequerido}.`,
        ),
      );
    }

    const manual = await input({
      message: `Punto de venta para ${etiqueta} (vacio si no aplica)`,
      default: previo !== null ? String(previo) : entorno === 'homologacion' ? '1' : '',
      validate: (v) => (v.trim() === '' || /^\d{1,5}$/.test(v.trim()) ? true : 'Numero de hasta 5 digitos, o vacio'),
    });
    return manual.trim() === '' ? null : Number(manual);
  }

  console.log(c.dim(`  Habilitados para ${etiqueta}:`));
  tabla(activos);

  return select<number | null>({
    message: `Punto de venta para ${etiqueta}`,
    default: previo !== null && numeros.includes(previo) ? previo : numeros[0],
    choices: [
      ...numeros.map((n) => ({ name: String(n).padStart(5, '0'), value: n as number | null })),
      { name: c.dim('(ninguno)'), value: null },
    ],
  });
}

/**
 * Devuelve el certificado del entorno que ya esta en disco: el anotado en la
 * config, o el de la ruta convencional si todavia no se anoto. Es lo que
 * distingue "falta el certificado" de "esta bajado pero sin registrar".
 */
export function certExistente(certPath: string | undefined, entorno: string): string | null {
  if (certPath && existsSync(certPath)) return certPath;
  const habitual = join(dirCerts(), `${entorno}.crt`);
  return existsSync(habitual) ? habitual : null;
}

function generarClaveYCsr(datos: {
  cuit: string;
  razonSocial: string;
  alias: string;
  entorno: string;
}): { keyPath: string; csrPath: string } {
  mkdirSync(dirCerts(), { recursive: true, mode: 0o700 });
  const keyPath = join(dirCerts(), `${datos.entorno}.key`);
  const csrPath = join(dirCerts(), `${datos.entorno}.csr`);

  if (existsSync(keyPath)) {
    aviso(`Ya existe ${keyPath}; se reutiliza la clave en lugar de generar otra.`);
  } else {
    execFileSync(openssl(), ['genrsa', '-out', keyPath, '2048'], { stdio: ['ignore', 'ignore', 'inherit'] });
    chmodSync(keyPath, 0o600);
  }

  // ARCA exige este subject: el serialNumber lleva el CUIT con el prefijo literal.
  // Las barras del DN se escapan porque openssl usa "/" como separador.
  const escaparDn = (v: string) => v.replace(/[/\\]/g, ' ').trim();
  const subject = `/C=AR/O=${escaparDn(datos.razonSocial)}/CN=${escaparDn(datos.alias)}/serialNumber=CUIT ${datos.cuit}`;

  execFileSync(openssl(), ['req', '-new', '-key', keyPath, '-subj', subject, '-out', csrPath], {
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  chmodSync(csrPath, 0o600);

  return { keyPath, csrPath };
}

/**
 * La bandera --perfil para los comandos que el setup imprime. Vacia en el
 * perfil default, para no ensuciar el caso de un solo emisor; presente en los
 * demas, porque el activo lo pudo haber cambiado otra corrida entre medio y
 * estas instrucciones se siguen en varias sesiones, no de una sentada.
 */
export function banderaPerfil(): string {
  return perfilActual() === PERFIL_DEFAULT ? '' : ` --perfil ${perfilActual()}`;
}

function imprimirInstruccionesCsr(csrPath: string, certPath: string, entorno: string, alias: string): void {
  titulo('Pasos que tenes que hacer en el sitio de ARCA');
  console.log(`  ${c.verde('Generado')}  ${c.bold(csrPath)}`);
  console.log(c.dim(`            el pedido de certificado, para pegar en ARCA (paso ${entorno === 'homologacion' ? '3' : '2'})`));
  console.log(`  ${c.amarillo('Falta')}     ${c.bold(certPath)}`);
  console.log(c.dim(`            todavia no existe: es donde vas a guardar lo que ARCA te devuelva\n`));

  if (entorno === 'homologacion') {
    // El autogestor WSASS no esta disponible por defecto: hay que adherirlo
    // como servicio primero, o la URL solo redirige al login y no deja entrar.
    console.log(`  ${c.bold('1.')} Adheri el servicio WSASS (una sola vez). Con tu clave fiscal de`);
    console.log(`     ${c.bold('persona fisica')} (no de persona juridica):`);
    console.log(`       "Administrador de Relaciones de Clave Fiscal" -> "Adherir servicio"`);
    console.log(`       -> ARCA -> Servicios interactivos`);
    console.log(`       -> ${c.bold('"WSASS - Autogestion Certificados Homologacion"')}`);
    console.log(c.dim(`     Si entras a WSASS sin este paso, solo vas a ver el login.`));
    console.log(`  ${c.bold('2.')} Entra al autogestor, desde "Mis Servicios" o directo:`);
    console.log(`     ${c.azul('https://wsass-homo.afip.gob.ar/wsass/portal/main.aspx')}`);
    console.log(`  ${c.bold('3.')} "Nuevo Certificado": pega el CSR y poné el alias ${c.bold(alias)}.`);
    console.log(c.dim(`     El alias solo admite letras y numeros, y no puede existir ya para tu CUIT.`));
    console.log(`  ${c.bold('4.')} Apretá "Crear DN y obtener certificado" ${c.amarillo('UNA SOLA VEZ')} y esperá.`);
    console.log(
      c.dim(
        `     La pagina tarda unos segundos y no muestra ningun indicio de que esta\n` +
          `     trabajando: ni spinner, ni boton deshabilitado. Parece que no tomo el click.\n` +
          `     Si volves a apretar, el segundo intento falla porque el alias ya existe, y el\n` +
          `     error te tapa el certificado que el primero si genero.`,
      ),
    );
    console.log(`  ${c.bold('5.')} Copia el certificado que aparece en "Resultado" y guardalo asi:`);
    console.log(`       ${c.bold(`cat > ${certPath}`)}   ${c.dim('(pega y cerra con Ctrl-D)')}`);
    console.log(`  ${c.bold('6.')} "Crear autorizacion a servicio": autoriza ${c.bold('wsfe')}, ${c.bold('wsfex')} y`);
    console.log(`       ${c.bold('ws_sr_constancia_inscripcion')} para ese alias. Son tres, una por vez.`);
    console.log(
      c.dim(
        `\n  Si perdiste el certificado porque el error tapo el resultado: el menu\n` +
          `  "Certificados" lista los que generaste, con un enlace "Ver" por cada uno.\n` +
          `  Si de ahi no sale el PEM, usa "Agregar certificado a alias" con el MISMO\n` +
          `  CSR: genera otro certificado para el alias que ya existe, sin tocar la clave.`,
      ),
    );
    console.log(c.dim(`  Manual de WSASS: https://www.afip.gob.ar/ws/WSASS/WSASS_manual.pdf`));
  } else {
    console.log(`  ${c.bold('1.')} ARCA con clave fiscal -> ${c.bold('"Administracion de Certificados Digitales"')}.`);
    console.log(`  ${c.bold('2.')} "Agregar alias": alias ${c.bold(alias)}, y subi el archivo ${c.bold(csrPath)}.`);
    console.log(c.dim(`     El alias solo admite letras y numeros, y no puede existir ya para tu CUIT.`));
    console.log(
      c.dim(
        `     El archivo esta en un directorio oculto: en el selector de archivos,\n` +
          `     Ctrl+H muestra los ocultos y Ctrl+L deja pegar la ruta. Subi el .csr,\n` +
          `     nunca el .key, que es tu clave privada y no sale de esta maquina.`,
      ),
    );
    console.log(`  ${c.bold('3.')} Descarga el certificado y guardalo asi:`);
    console.log(`       ${c.bold(`cat > ${certPath}`)}   ${c.dim('(pega y cerra con Ctrl-D)')}`);
    console.log(`  ${c.bold('4.')} ARCA con clave fiscal -> "Administrador de Relaciones de Clave Fiscal"`);
    console.log(`     -> "Nueva Relacion" -> ${c.bold('BUSCAR')} -> ${c.bold('ARCA')} -> ${c.bold('WebServices')}.`);
    console.log(`     Autoriza estos tres servicios, uno por vez:`);
    console.log(`       ${c.bold('wsfe')}                          facturas A/B/C`);
    console.log(`       ${c.bold('wsfex')}                         facturas E`);
    console.log(`       ${c.bold('ws_sr_constancia_inscripcion')}  padron (opcional)`);
    console.log(`     En cada una, ${c.bold('representante = el alias ' + alias)}.`);
    console.log(
      c.dim(
        `     Elegilos por el id del HTML, no por el nombre: las etiquetas de la lista\n` +
          `     no coinciden con las del catalogo de ARCA. El de padron figura como\n` +
          `     "Consulta de constancia de inscripcion" y no dice "padron" en el titulo,\n` +
          `     mientras que los "Consulta a Padron A4/A10/A13" son otros servicios.\n` +
          `     En la consola del navegador, parado en esa lista:\n`,
      ),
    );
    console.log(
      c.dim(
        `       console.table([...document.querySelectorAll('[id]')]\n` +
          `         .filter(e => ['wsfe','wsfex','ws_sr_constancia_inscripcion'].includes(e.id))\n` +
          `         .map(e => ({ id: e.id, texto: e.closest('tr,li,div').innerText.trim() })));\n`,
      ),
    );
    console.log(
      c.dim(
        `     Sin la relacion el WSAA igual te entrega el ticket y recien falla la\n` +
          `     llamada al servicio, asi que el sintoma no apunta a este paso.`,
      ),
    );
    console.log(`  ${c.bold('5.')} Dar de alta los puntos de venta en ${c.bold('"Administracion de Puntos de Venta y Domicilios"')}.`);
    console.log(
      c.dim(
        `     En el selector "Sistema": RAW ("RECE para aplicativo y web services")\n` +
          `     para A/B/C, FEEWS ("Comprobantes de Exportacion - Web Services") para\n` +
          `     las E. Ojo que FEERCEL es parecido pero es Comprobantes en Linea.\n` +
          `     El punto de venta es por sistema de\n` +
          `     emision: el que usas en Comprobantes en Linea no se puede reutilizar y\n` +
          `     el servicio lo rechaza con 1607. La numeracion del nuevo arranca en 1.\n` +
          `     Se asocia a un domicilio, que es el que se imprime: si te mudaste,\n` +
          `     actualizalo en ARCA antes de dar de alta el punto de venta.`,
      ),
    );
    console.log(`  ${c.bold('6.')} Verifica que las relaciones quedaron, contra el servicio y no contra la UI:`);
    console.log(`       ${c.bold(`arca${banderaPerfil()} --entorno produccion estado`)}`);
    console.log(c.dim(`     La activacion suele ser inmediata, pero ARCA admite hasta 24 h.`));
  }
  console.log(
    c.dim(
      `\n  Cuando tengas el .crt guardado, volve a correr \`arca${banderaPerfil()} setup\` y responde\n` +
        `  que SI a "ya tenes el certificado": reutiliza esta misma clave y valida que sean par.\n` +
        `  El certificado vence en 2 anos; \`arca${banderaPerfil()} estado\` te avisa cuando se acerque.`,
    ),
  );
}

/** Un certificado que no corresponde a la clave privada es el error mas comun y el mas opaco. */
function verificarParCertClave(certPath: string, keyPath: string): void {
  try {
    const modCert = execFileSync(openssl(), ['x509', '-noout', '-modulus', '-in', certPath]).toString();
    const modKey = execFileSync(openssl(), ['rsa', '-noout', '-modulus', '-in', keyPath]).toString();
    if (modCert.trim() !== modKey.trim()) {
      throw new Error(
        'El certificado y la clave privada no son un par: el certificado fue emitido ' +
          'para otro CSR. Volvé a generar el CSR con esta clave, o usá la clave original.',
      );
    }
    const delCert = cuitDeCertificado(certPath);
    if (delCert) campo('CUIT del certificado', delCert);
    const fechas = execFileSync(openssl(), ['x509', '-noout', '-dates', '-subject', '-in', certPath]).toString();
    const vence = /notAfter=(.+)/.exec(fechas)?.[1]?.trim();
    if (vence) {
      const ts = Date.parse(vence);
      if (Number.isFinite(ts)) {
        const dias = Math.floor((ts - Date.now()) / 86_400_000);
        if (dias < 0) throw new Error(`El certificado vencio hace ${-dias} dias (${vence}).`);
        if (dias < 30) aviso(`El certificado vence en ${dias} dias (${vence}).`);
        else exito(`Certificado valido, vence en ${dias} dias.`);
      }
    }
  } catch (e) {
    if (e instanceof Error && /no son un par|vencio/.test(e.message)) throw e;
    aviso(`No pude verificar el certificado con openssl: ${e instanceof Error ? e.message : String(e)}`);
  }
}

