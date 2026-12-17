import { homedir } from 'node:os';
import { join } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync, existsSync, chmodSync, readdirSync } from 'node:fs';
import { verificarCuitDelCertificado } from './cert.ts';
import type { Config, ConfigEntorno, Entorno } from './types.ts';

function raizConfig(): string {
  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'arca-facturador');
}

function raizDatos(): string {
  return join(process.env.XDG_DATA_HOME ?? join(homedir(), '.local', 'share'), 'arca-facturador');
}

// --- Perfiles -------------------------------------------------------------
//
// Un perfil es un emisor: un CUIT con su certificado, sus puntos de venta, su
// numeracion, sus comprobantes y sus clientes. Entre perfiles no se comparte
// nada: repetir la carga de un cliente es barato, mezclar dos contribuyentes
// no tiene arreglo.
//
// El perfil no puede salir de config.json, porque hace falta saberlo para
// elegir cual config.json leer. Sale de --perfil, de ARCA_PERFIL o de
// perfil.json, en ese orden.
//
// Es estado de proceso y no un parametro mas porque no varia dentro de una
// invocacion: es "con que CUIT corre esto". Igual que ajustarCifradosTls(), se
// fija una vez al arrancar; el menu lo cambia llamando a fijarPerfil().

export const PERFIL_DEFAULT = 'default';

let perfilActivo: string = PERFIL_DEFAULT;

/**
 * El perfil nombra un directorio, asi que se restringe a lo que es seguro
 * pegar en una ruta: sin barras, sin puntos, sin espacios.
 */
export function validarIdPerfil(id: string): string {
  const limpio = id.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(limpio)) {
    throw new Error(
      `Perfil invalido: "${id}". Solo minusculas, numeros y guiones, ` +
        'empezando con letra o numero, hasta 32 caracteres.',
    );
  }
  return limpio;
}

export function perfilActual(): string {
  return perfilActivo;
}

export function fijarPerfil(id: string): void {
  perfilActivo = validarIdPerfil(id);
}

/** Donde se recuerda el perfil elegido, para no tener que pasar --perfil siempre. */
function rutaPerfilGuardado(): string {
  return join(raizConfig(), 'perfil.json');
}

function perfilGuardado(): string | null {
  const ruta = rutaPerfilGuardado();
  if (!existsSync(ruta)) return null;
  try {
    const { activo } = JSON.parse(readFileSync(ruta, 'utf8')) as { activo?: unknown };
    return typeof activo === 'string' && activo ? activo : null;
  } catch {
    return null;
  }
}

export function guardarPerfilActivo(id: string): void {
  const limpio = validarIdPerfil(id);
  mkdirSync(raizConfig(), { recursive: true, mode: 0o700 });
  writeFileSync(rutaPerfilGuardado(), JSON.stringify({ activo: limpio }, null, 2) + '\n', { mode: 0o600 });
}

/**
 * Que perfil corresponde a esta invocacion. A diferencia del entorno, el perfil
 * guardado si manda cuando no hay bandera: equivocarse de emisor se nota en el
 * encabezado de cada comando, y tener que escribir --perfil en cada llamada
 * invita a automatizarlo mal.
 */
export function resolverPerfil(override?: string): string {
  const pedido = override ?? process.env.ARCA_PERFIL ?? perfilGuardado();
  return pedido ? validarIdPerfil(pedido) : PERFIL_DEFAULT;
}

/**
 * Los perfiles que ya tienen configuracion. El default vive en la raiz y no en
 * perfiles/, para que las instalaciones que existian antes de que hubiera
 * perfiles sigan encontrando sus datos donde los dejaron.
 */
export function listarPerfiles(): string[] {
  const ids: string[] = [];
  if (existsSync(join(raizConfig(), 'config.json'))) ids.push(PERFIL_DEFAULT);
  const dir = join(raizConfig(), 'perfiles');
  if (existsSync(dir)) {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory() && existsSync(join(dir, e.name, 'config.json'))) ids.push(e.name);
    }
  }
  return ids;
}

function enPerfil(raiz: string): string {
  return perfilActivo === PERFIL_DEFAULT ? raiz : join(raiz, 'perfiles', perfilActivo);
}

export function dirConfig(): string {
  return enPerfil(raizConfig());
}

export function rutaConfig(): string {
  return join(dirConfig(), 'config.json');
}

/** Donde van la clave privada, el CSR y el certificado del perfil activo. */
export function dirCerts(): string {
  return join(dirConfig(), 'certs');
}

/**
 * Los datos se separan por entorno. Homologacion y produccion llevan
 * numeraciones de comprobante independientes y no deben mezclarse nunca.
 */
export function dirDatos(entorno: Entorno): string {
  const dir = join(dirDatosRaiz(), entorno);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/** Raiz de datos del perfil activo, para lo que es comun a los dos entornos. */
export function dirDatosRaiz(): string {
  const dir = enPerfil(raizDatos());
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export const ENTORNO_VACIO: ConfigEntorno = {
  certPath: '',
  keyPath: '',
  ptoVtaFe: null,
  ptoVtaFex: null,
};

export const CONFIG_DEFAULT: Config = {
  entorno: 'homologacion',
  cuit: '',
  razonSocial: '',
  domicilio: '',
  condicionIva: '',
  ingresosBrutos: '',
  inicioActividades: '',
  dirPdf: join(homedir(), 'Documents', 'Facturas'),
  entornos: { homologacion: { ...ENTORNO_VACIO }, produccion: { ...ENTORNO_VACIO } },
  defaults: { monedaExterior: 'DOL', idiomaCbte: 2, umed: 7 },
};

export function existeConfig(): boolean {
  return existsSync(rutaConfig());
}

export function leerConfig(): Config {
  if (!existeConfig()) {
    const cual = perfilActivo === PERFIL_DEFAULT ? '' : ` para el perfil "${perfilActivo}"`;
    const bandera = perfilActivo === PERFIL_DEFAULT ? '' : ` --perfil ${perfilActivo}`;
    throw new Error(`No hay configuracion todavia${cual}. Corre \`arca${bandera} setup\` primero.`);
  }
  const crudo = JSON.parse(readFileSync(rutaConfig(), 'utf8')) as Record<string, unknown>;
  return normalizarConfig(crudo);
}

/**
 * Lleva una config leida de disco a la forma actual.
 *
 * Las versiones viejas guardaban certPath, keyPath y los puntos de venta
 * sueltos en la raiz, sin separar por entorno. Lo que hubiera ahi se asigna al
 * entorno que esa config declaraba, que es el unico para el que esos valores
 * podian ser validos.
 */
export function normalizarConfig(crudo: Record<string, unknown>): Config {
  const entorno = (crudo['entorno'] === 'produccion' ? 'produccion' : 'homologacion') as Entorno;
  const entornos = (crudo['entornos'] ?? {}) as Partial<Record<Entorno, Partial<ConfigEntorno>>>;

  const legado: Partial<ConfigEntorno> = {};
  if (typeof crudo['certPath'] === 'string') legado.certPath = crudo['certPath'];
  if (typeof crudo['keyPath'] === 'string') legado.keyPath = crudo['keyPath'];
  if (typeof crudo['ptoVtaFe'] === 'number' || crudo['ptoVtaFe'] === null) {
    legado.ptoVtaFe = crudo['ptoVtaFe'] as number | null;
  }
  if (typeof crudo['ptoVtaFex'] === 'number' || crudo['ptoVtaFex'] === null) {
    legado.ptoVtaFex = crudo['ptoVtaFex'] as number | null;
  }

  const armar = (e: Entorno): ConfigEntorno => ({
    ...ENTORNO_VACIO,
    // El legado solo aplica al entorno que la config vieja tenia activo.
    ...(e === entorno ? legado : {}),
    ...(entornos[e] ?? {}),
  });

  return {
    entorno,
    cuit: typeof crudo['cuit'] === 'string' ? crudo['cuit'] : '',
    razonSocial: typeof crudo['razonSocial'] === 'string' ? crudo['razonSocial'] : '',
    domicilio: typeof crudo['domicilio'] === 'string' ? crudo['domicilio'] : '',
    condicionIva: typeof crudo['condicionIva'] === 'string' ? crudo['condicionIva'] : '',
    ingresosBrutos: typeof crudo['ingresosBrutos'] === 'string' ? crudo['ingresosBrutos'] : '',
    inicioActividades: typeof crudo['inicioActividades'] === 'string' ? crudo['inicioActividades'] : '',
    dirPdf: typeof crudo['dirPdf'] === 'string' && crudo['dirPdf'] ? crudo['dirPdf'] : CONFIG_DEFAULT.dirPdf,
    entornos: { homologacion: armar('homologacion'), produccion: armar('produccion') },
    defaults: {
      ...CONFIG_DEFAULT.defaults,
      ...((crudo['defaults'] ?? {}) as Partial<Config['defaults']>),
    },
  };
}

/** Los ajustes del entorno pedido. */
export function configDe(config: Config, entorno: Entorno): ConfigEntorno {
  return config.entornos[entorno] ?? { ...ENTORNO_VACIO };
}

export function guardarConfig(config: Config): void {
  const ruta = rutaConfig();
  mkdirSync(dirConfig(), { recursive: true, mode: 0o700 });
  writeFileSync(ruta, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
  chmodSync(ruta, 0o600);
}

/**
 * El entorno puede forzarse por bandera o variable de entorno para no tener
 * que reconfigurar. Produccion siempre requiere pedirla explicitamente desde
 * la config: ninguna bandera la activa por accidente al revés.
 */
export function resolverEntorno(config: Config, override?: string): Entorno {
  const pedido = override ?? process.env.ARCA_ENTORNO;
  if (!pedido) return config.entorno;
  if (pedido === 'homologacion' || pedido === 'homo') return 'homologacion';
  if (pedido === 'produccion' || pedido === 'prod') return 'produccion';
  throw new Error(`Entorno invalido: "${pedido}". Valores: homologacion | produccion`);
}

export function validarEmisor(config: Config, entorno: Entorno): void {
  if (!/^\d{11}$/.test(config.cuit)) {
    throw new Error('Configuracion incompleta: falta el CUIT del emisor. Corre `arca setup`.');
  }

  const ent = configDe(config, entorno);
  if (!ent.certPath || !ent.keyPath) {
    throw new Error(
      `No hay certificado configurado para ${entorno}.\n` +
        `Cada entorno usa el suyo: el de testing no sirve en produccion ni al reves.\n` +
        `Corre \`arca setup --entorno ${entorno}\` para configurarlo.`,
    );
  }
  if (!existsSync(ent.certPath)) {
    throw new Error(`El certificado de ${entorno} no existe en ${ent.certPath}`);
  }
  if (!existsSync(ent.keyPath)) {
    throw new Error(`La clave privada de ${entorno} no existe en ${ent.keyPath}`);
  }

  // Que el certificado sea del CUIT que va a facturar. El control de fondo esta
  // en wsaa, donde no se puede esquivar, pero aca se detecta antes de empezar y
  // el comando falla una sola vez en vez de una por servicio.
  verificarCuitDelCertificado(ent.certPath, config.cuit, perfilActivo);
}
