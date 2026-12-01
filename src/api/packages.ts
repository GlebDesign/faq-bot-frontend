import { httpRequest } from '../api';
import { cabinetMutation, listPages } from './cabinet';

export type Package = { id: string; name: string; requests: number };
export type PackageRequest = {
  id: string;
  package_id: string;
  requests: number;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  reason: string | null;
  created_at: string;
};
export type Balance = {
  account_id: string;
  remaining_requests: number;
  reserved_requests: number;
  expires_at: string | null;
  allocations: { active_count: number; active_requests: number };
  usage: { consumed_requests: number };
};
export type Decision =
  | { status: 'approved'; basis: { kind: 'external_order'; order_id: string } }
  | {
      status: 'approved';
      basis: {
        kind: 'manual_grant';
        service_code: string;
        reference_id: string;
      };
    }
  | { status: 'rejected'; reason: string };
const collection = '/v1/package-requests';
const item = (id: string) => `${collection}/${encodeURIComponent(id)}`;

export const packagesApi = {
  catalog: (signal?: AbortSignal) => listPages<Package>('/v1/packages', signal),
  balance: (signal?: AbortSignal) => httpRequest<Balance>('/v1/packages/balance', { signal }),
  requests: (signal?: AbortSignal) => listPages<PackageRequest>(collection, signal),
  request: (id: string) => httpRequest<PackageRequest>(item(id)),
  create: (id: string, key: string) =>
    cabinetMutation<PackageRequest>(collection, 'POST', key, { package_id: id }),
  cancel: (id: string) => cabinetMutation<PackageRequest>(item(id), 'DELETE'),
  decide: (id: string, decision: Decision, key: string) =>
    cabinetMutation<PackageRequest & { replayed: boolean }>(
      `/v1/platform/package-requests/${encodeURIComponent(id)}`,
      'PATCH',
      key,
      decision,
    ),
};
