import { anatomyReferenceArtwork } from '@/lib/quote/anatomy-reference-artwork';
import { contractReferenceProduct, contractSketchProduct } from '@/lib/quote/contract-product-family';
import { CrmAuthError } from './auth';

/** Use the renderer's identity rules and official category collection. A category
 * reference is valid when exact configuration artwork is unavailable. */
export function assertContractArtworkReady(lines: readonly {
  room?: string | null;
  productName: string;
  options?: readonly string[];
  showDesignOptions?: boolean;
  designOptions?: readonly { productName: string; options?: readonly string[] }[];
}[]): void {
  const missing = lines.flatMap(line => line.showDesignOptions && line.designOptions?.length
    ? line.designOptions.map(design => ({ ...design, room: line.room })) : [{ ...line, room: line.room }]).filter(line => {
    const options = [...(line.options ?? [])];
    const product = contractReferenceProduct(contractSketchProduct(line.productName, options), options);
    return !anatomyReferenceArtwork(product, options);
  });
  if (missing.length) {
    throw new CrmAuthError(409, `Official 805 sketch required for ${missing.map(line => line.room || line.productName || 'unnamed item').join(', ')}. Review the product type and its official sketch before sending or signing.`);
  }
}
