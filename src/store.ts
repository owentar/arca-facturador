import { join } from 'node:path';
import { readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs';
import { dirDatos, dirDatosRaiz } from './config.ts';
import type { Cliente, ComprobanteRegistro, Entorno, TicketAcceso } from './types.ts';

/** Escritura atomica: se escribe a .tmp y se renombra, para no dejar un JSON a medias. */
function escribirJson(ruta: string, datos: unknown): void {
  const tmp = `${ruta}.tmp`;
  writeFileSync(tmp, JSON.stringify(datos, null, 2) + '\n', { mode: 0o600 });
  renameSync(tmp, ruta);
}

function leerJson<T>(ruta: string, porDefecto: T): T {
  if (!existsSync(ruta)) return porDefecto;
  const texto = readFileSync(ruta, 'utf8').trim();
  if (texto === '') return porDefecto;
  return JSON.parse(texto) as T;
}

// --- Clientes -------------------------------------------------------------
// Los clientes son compartidos entre entornos: la misma ACME Corp se factura
// en homologacion para probar y en produccion de verdad.

function rutaClientes(): string {
  return join(dirDatosRaiz(), 'clientes.json');
}

export function listarClientes(): Cliente[] {
  return leerJson<Cliente[]>(rutaClientes(), []);
}

export function buscarCliente(id: string): Cliente | undefined {
  const needle = id.trim().toLowerCase();
  const clientes = listarClientes();
  return (
    clientes.find((c) => c.id.toLowerCase() === needle) ??
    clientes.find((c) => c.nombre.toLowerCase() === needle) ??
    clientes.find((c) => c.nombre.toLowerCase().includes(needle))
  );
}

export function guardarCliente(cliente: Cliente): void {
  const clientes = listarClientes();
  const i = clientes.findIndex((c) => c.id === cliente.id);
  if (i >= 0) clientes[i] = cliente;
  else clientes.push(cliente);
  clientes.sort((a, b) => a.id.localeCompare(b.id));
  escribirJson(rutaClientes(), clientes);
}

export function borrarCliente(id: string): boolean {
  const clientes = listarClientes();
  const quedan = clientes.filter((c) => c.id !== id);
  if (quedan.length === clientes.length) return false;
  escribirJson(rutaClientes(), quedan);
  return true;
}

/** Deriva un id corto y estable a partir del nombre. */
export function slug(nombre: string): string {
  return nombre
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
}

// --- Comprobantes ---------------------------------------------------------

function rutaComprobantes(entorno: Entorno): string {
  return join(dirDatos(entorno), 'comprobantes.json');
}

export function listarComprobantes(entorno: Entorno): ComprobanteRegistro[] {
  return leerJson<ComprobanteRegistro[]>(rutaComprobantes(entorno), []);
}

export function guardarComprobante(reg: ComprobanteRegistro): void {
  const todos = listarComprobantes(reg.entorno);
  const i = todos.findIndex((c) => c.id === reg.id);
  if (i >= 0) todos[i] = reg;
  else todos.push(reg);
  escribirJson(rutaComprobantes(reg.entorno), todos);
}

// --- Ticket de acceso (WSAA) ---------------------------------------------

function rutaTicket(entorno: Entorno, servicio: string): string {
  return join(dirDatos(entorno), `ta-${servicio}.json`);
}

export function leerTicket(entorno: Entorno, servicio: string): TicketAcceso | null {
  return leerJson<TicketAcceso | null>(rutaTicket(entorno, servicio), null);
}

export function guardarTicket(entorno: Entorno, servicio: string, ticket: TicketAcceso): void {
  escribirJson(rutaTicket(entorno, servicio), ticket);
}

// --- Contador de Id de requerimiento (WSFEX) -----------------------------
//
// FEXAuthorize exige un Cmp.Id unico y creciente por CUIT. El WS lo recuerda
// (FEXGetLast_ID), pero guardamos una copia local para detectar desincronizaciones.

function rutaUltimoId(entorno: Entorno): string {
  return join(dirDatos(entorno), 'wsfex-ultimo-id.json');
}

export function leerUltimoIdLocal(entorno: Entorno): number {
  return leerJson<{ id: number }>(rutaUltimoId(entorno), { id: 0 }).id;
}

export function guardarUltimoIdLocal(entorno: Entorno, id: number): void {
  escribirJson(rutaUltimoId(entorno), { id });
}

// --- Cache de tablas de parametros ---------------------------------------
//
// Las tablas de ARCA (paises, monedas, unidades) cambian muy de vez en cuando
// pero hacen falta para imprimir nombres en vez de codigos. Se cachean en disco
// para no agregar una llamada por comprobante.

type CacheParams = { actualizado: string; filas: Record<string, unknown>[] };

const VIDA_CACHE_MS = 30 * 24 * 60 * 60 * 1000;

function rutaCacheParams(entorno: Entorno, metodo: string): string {
  return join(dirDatos(entorno), `params-${metodo}.json`);
}

export function leerCacheParams(entorno: Entorno, metodo: string): Record<string, unknown>[] | null {
  const c = leerJson<CacheParams | null>(rutaCacheParams(entorno, metodo), null);
  if (!c) return null;
  if (Date.now() - Date.parse(c.actualizado) > VIDA_CACHE_MS) return null;
  return c.filas;
}

export function guardarCacheParams(entorno: Entorno, metodo: string, filas: Record<string, unknown>[]): void {
  escribirJson(rutaCacheParams(entorno, metodo), { actualizado: new Date().toISOString(), filas });
}
