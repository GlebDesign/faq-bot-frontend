import { ApiError, httpRequest } from '../api';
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

const id = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value);
const count = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0;
function packageRequest(value: PackageRequest) {
  if (
    !value ||
    !id(value.id) ||
    !id(value.package_id) ||
    !count(value.requests) ||
    value.requests < 1 ||
    !['pending', 'approved', 'rejected', 'cancelled'].includes(value.status) ||
    (value.reason !== null && typeof value.reason !== 'string') ||
    !Number.isFinite(Date.parse(value.created_at))
  )
    throw new ApiError(502, 'Не удалось прочитать заявку на пополнение.');
  return value;
}
export const packagesApi = {
  async catalog(signal?: AbortSignal) {
    const values = await listPages<Package>('/v1/packages', signal);
    if (
      values.some(
        (value) =>
          !value ||
          !id(value.id) ||
          typeof value.name !== 'string' ||
          !value.name.trim() ||
          !count(value.requests) ||
          value.requests < 1,
      )
    )
      throw new ApiError(502, 'Не удалось прочитать список пакетов.');
    return values;
  },
  async balance(signal?: AbortSignal) {
    const value = await httpRequest<Balance>('/v1/packages/balance', { signal });
    if (
      !value ||
      !id(value.account_id) ||
      !count(value.remaining_requests) ||
      !count(value.reserved_requests) ||
      !count(value.allocations?.active_count) ||
      !count(value.allocations?.active_requests) ||
      !count(value.usage?.consumed_requests) ||
      (value.expires_at !== null && !Number.isFinite(Date.parse(value.expires_at)))
    )
      throw new ApiError(502, 'Не удалось прочитать баланс. Повторите загрузку.');
    return value;
  },
  async requests(signal?: AbortSignal) {
    return (await listPages<PackageRequest>(collection, signal)).map(packageRequest);
  },
  async request(id: string) {
    const value = packageRequest(await httpRequest<PackageRequest>(item(id)));
    if (value.id !== id) throw new ApiError(502, 'Сервер вернул другую заявку.');
    return value;
  },
  async create(id: string, key: string) {
    return packageRequest(
      await cabinetMutation<PackageRequest>(collection, 'POST', key, { package_id: id }),
    );
  },
  async cancel(id: string) {
    return packageRequest(await cabinetMutation<PackageRequest>(item(id), 'DELETE'));
  },
  async decide(id: string, decision: Decision, key: string) {
    const value = await cabinetMutation<PackageRequest & { replayed: boolean }>(
      `/v1/platform/package-requests/${encodeURIComponent(id)}`,
      'PATCH',
      key,
      decision,
    );
    packageRequest(value);
    if (value.id !== id || typeof value.replayed !== 'boolean')
      throw new ApiError(502, 'Не удалось подтвердить решение по заявке.');
    return value;
  },
};
