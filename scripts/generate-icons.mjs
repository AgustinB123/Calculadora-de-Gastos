// Regenera los PNG de public/icons a partir de public/icons/icon.svg.  Uso: npm run icons
import { readFileSync, writeFileSync } from "node:fs";
import { Resvg } from "@resvg/resvg-js";

const dir = new URL("../public/icons/", import.meta.url);
const svg = readFileSync(new URL("icon.svg", dir), "utf8");
// Variante maskable: fondo a sangre (sin esquinas redondeadas); el contenido ya queda dentro de la zona segura (80 %).
const maskableSvg = svg.replace(' rx="112"', "");

const render = (source, size, file) => {
  const png = new Resvg(source, { fitTo: { mode: "width", value: size } }).render().asPng();
  writeFileSync(new URL(file, dir), png);
  console.log(`${file} (${size}px)`);
};

render(svg, 192, "icon-192.png");
render(svg, 512, "icon-512.png");
render(maskableSvg, 512, "icon-maskable-512.png");
render(maskableSvg, 180, "apple-touch-icon.png"); // iOS aplica su propia máscara
