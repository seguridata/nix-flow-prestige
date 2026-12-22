import { pdfjs } from "react-pdf";

/**
 * El worker de pdf.js sale de nuestro propio dominio (el empaquetador lo publica en `_next/static`), no de un CDN:
 * pdf.js no pide el documento hasta tener el worker, así que un CDN lento o filtrado por la red de una empresa dejaba
 * la hoja en «Cargando…». `pdfjs-dist` va fijado en package.json a la versión exacta que usa react-pdf; si difieren,
 * pdf.js rechaza el documento.
 */
pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();
