/** Sign-off statements (pure, no I/O — also used by the seed). */
import type { Inspection, SignParty } from "../types.js";

export function statements(insp: Inspection): Record<SignParty, string> {
  const t = insp.template;
  return {
    worker: `I carried out this ${t.name.toLowerCase()} of ${insp.property.name}, and this record reflects what I observed and captured.`,
    client: `I have reviewed this record of ${insp.property.name} and acknowledge it lists the items found. Signing does not waive any open item or concern.`,
    ops: `On behalf of ${insp.parties.ops}, I confirm the decisions and costs on this record were made by our team.`,
  };
}
