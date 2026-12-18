declare module "pdfmake" {
  const pdfmake: {
    addFonts: (fonts: unknown) => void;
    urlAccessPolicy: ((url: string) => boolean) | null;
    localAccessPolicy: ((path: string) => boolean) | null;
    createPdf: (definition: Record<string, unknown>) => {
      getBuffer: () => Promise<Uint8Array>;
    };
  };
  export default pdfmake;
}

declare module "pdfmake/fonts/Roboto.js" {
  const Roboto: Record<string, Record<string, string>>;
  export default Roboto;
}
