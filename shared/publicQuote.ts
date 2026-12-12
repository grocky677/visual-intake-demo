import type { CrmStage, CustomerCopy } from './crm';
import type { BookingSlot } from './slots';
import type { Mode } from './types';

export type PublicQuote = {
  token: string;
  businessName: string;
  customerName: string;
  mode: Mode;
  headline: string;
  stage: CrmStage;
  approved: boolean;
  customer: CustomerCopy | null;
  lowCents: number | null;
  highCents: number | null;
  slots: BookingSlot[];
  scheduledAt: number | null;
  catalogVersion: string;
  disclaimer?: string;
};
