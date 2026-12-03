// Pure transform for the pinned, bundled upstream engine. No global loader hooks
// and no writes to node_modules. The transformed module is evaluated in memory.
export function extendEngineSource(source, catalogUrl) {
  const replacements = [
    [
      "var baseCatalog = parseDigimonCatalog(referencedData);",
      "var baseCatalog = parseDigimonCatalog(magpieMergeCatalog(referencedData));",
    ],
    [
      "const referenced = (EVOLUTION_ROUTES.get(node.id) ?? []).map((route) => {",
      "const referenced = [...(EVOLUTION_ROUTES.get(node.id) ?? []), ...magpieEvolutionRoutes(node.id)].map((route) => {",
    ],
  ];
  let extended = source;
  for (const [marker, replacement] of replacements) {
    if (extended.split(marker).length !== 2) {
      throw new Error("Unsupported digital-pet engine bundle: catalog construction changed; review pet.catalog-hook.mjs before upgrading");
    }
    extended = extended.replace(marker, replacement);
  }
  return `import { applyExternalCatalog as magpieMergeCatalog, externalEvolutionRoutes as magpieEvolutionRoutes } from ${JSON.stringify(catalogUrl)};\n`
    + extended
    + "\nexport { DIGIMON_CATALOG as MAGPIE_ENGINE_CATALOG };\n//# sourceURL=magpie-extended-digital-pet-engine.mjs\n";
}
