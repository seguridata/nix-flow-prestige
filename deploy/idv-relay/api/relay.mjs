// Función de Vercel: todas las rutas del relay llegan aquí por las reescrituras de vercel.json.
import { handle } from '../relay.mjs';

export const GET = (request) => handle(request);
export const POST = (request) => handle(request);
