
import { findCloudDriveDriver } from '@shared/clouddrive/drivers'
import { DriverError, type DriverContext, type DriverEntry, type DriverListOptions, type DriverListResult, type DriverUploadOptions, type MountDriver } from './contract'
import { HttpDriverBase } from './http'
import type { Yun139Type, PersonalItem, RawItem, ApiPayload } from './yun139-driver-support'
export abstract class Yun139DriverBase extends HttpDriverBase implements MountDriver {

  readonly definition = findCloudDriveDriver('139')!

  readonly capabilities = this.definition.capabilities

  protected authorization = ''

  protected account = ''

  protected personalHost = ''

  protected familyHost = ''

  protected groupHost = ''

  protected readonly pathIds = new Map<string, string>()

  constructor(ctx: DriverContext) {
    super(ctx)
  }
  abstract type(): Yun139Type;
  abstract cloudId(): string;
  abstract rootId(): string;
  abstract username(): string;
  abstract password(): string;
  abstract mailCookies(): string;
  abstract hasPassword(): boolean;
  abstract authString(): string;
  abstract extractAccount(authorization: string): string;
  abstract login(force: boolean): Promise<void>;
  abstract doLogin(force: boolean): Promise<void>;
  abstract refreshIfNeeded(): Promise<void>;
  abstract probe(): Promise<boolean>;
  abstract rawPost<T extends ApiPayload = ApiPayload>(url: string, body: unknown): Promise<T>;
  abstract loadRoutes(): Promise<void>;
  abstract buildRequestUrls(path: string): string[];
  abstract detectWrongListing(parentId: string, items: unknown): string | null;
  abstract api<T extends ApiPayload = ApiPayload>(path: string, body: unknown, validate?: (payload: T) => string | null): Promise<T>;
  abstract run<T>(work: () => Promise<T>): Promise<T>;
  abstract personalPage(parentId: string, cursor: string, pageSize: number): Promise<{ items: PersonalItem[]; next: string }>;
  abstract personalPageNumber(parentId: string, page: number, pageSize: number): Promise<{ items: PersonalItem[]; next: string }>;
  abstract personalAll(parentId: string, pageSize?: number): Promise<PersonalItem[]>;
  abstract listFolderItems(folderId: string): Promise<RawItem[]>;
  abstract personalRaw(item: PersonalItem): RawItem;
  abstract entryOf(item: RawItem): DriverEntry;
  abstract resolveFolderId(path: string, create?: boolean): Promise<string>;
  abstract resolveFile(path: string): Promise<RawItem>;
  abstract list(path: string, options?: DriverListOptions): Promise<DriverListResult>;
  abstract stat(path: string): Promise<DriverEntry>;
  abstract downloadUrl(item: RawItem, path: string): Promise<string>;
  abstract read(path: string, range?: string | null): Promise<Response>;
  abstract directLink(path: string): Promise<string | null>;
  abstract responseError(status: number, prefix: string): DriverError;
  abstract commonAccount(): { account: string; accountType: number };
  abstract newJson(data: Record<string, unknown>): Record<string, unknown>;
  abstract createFolder(parentId: string, name: string, path: string): Promise<void>;
  abstract mkdir(path: string): Promise<void>;
  abstract renameItem(item: RawItem, path: string, newName: string): Promise<void>;
  abstract rename(path: string, newName: string): Promise<void>;
  abstract batchOperation(item: RawItem, move: boolean, destinationId: string, destinationPath: string): Promise<void>;
  abstract renameCopiedItem(parentId: string, destinationPath: string, oldName: string, newName: string): Promise<void>;
  abstract move(fromPath: string, toPath: string): Promise<void>;
  abstract copy(fromPath: string, toPath: string): Promise<void>;
  abstract remove(path: string): Promise<void>;
  abstract partSize(): number;
  abstract upload(path: string, body: Uint8Array | ReadableStream, options: DriverUploadOptions): Promise<void>;
  abstract uploadPersonal(name: string, parentId: string, bytes: Uint8Array, options: DriverUploadOptions): Promise<void>;
  abstract uploadLegacy(name: string, parentId: string, bytes: Uint8Array, options: DriverUploadOptions): Promise<void>;
  abstract test(): Promise<{ ok: boolean; message: string }>;
  abstract passwordLogin(): Promise<string>;
}
