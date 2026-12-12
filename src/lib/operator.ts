/**
 * Who runs this instance: the identity the legal pages print. Fill these in
 * for your own installation; a field left empty shows as a placeholder on the
 * page. `representative` is the person who answers for the instance, and
 * `representativeLabel` says in what role: "Inhaber" for a sole
 * proprietorship, "Vertreten durch" for a company.
 */
export interface Operator {
  name: string;
  representativeLabel: string;
  representative: string;
  street: string;
  city: string;
  country: string;
  email: string;
  phone: string;
  vatId: string;
  register: string;
  /** Completes "Einen Datenschutzbeauftragten haben wir ...". */
  dataProtectionOfficer: string;
  /** Processors under Art. 28 GDPR, listed in the privacy notice. */
  processors: Processor[];
  /** How long this instance keeps backups and server logs, as full sentences. */
  retention: string;
  /** The data protection authority responsible for the operator, with address. */
  supervisoryAuthority: string;
}

export interface Processor {
  purpose: string;
  name: string;
}

export const OPERATOR: Operator = {
  name: "",
  representativeLabel: "",
  representative: "",
  street: "",
  city: "",
  country: "",
  email: "",
  phone: "",
  vatId: "",
  register: "",
  dataProtectionOfficer: "",
  processors: [],
  retention: "",
  supervisoryAuthority: "",
};
