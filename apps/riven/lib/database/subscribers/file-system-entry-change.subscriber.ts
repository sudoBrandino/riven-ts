import { FileSystemEntry } from "@repo/util-plugin-sdk/dto/entities";

import { ChangeSetType } from "@mikro-orm/core";

import { attrCache } from "#vfs/utilities/attr-cache.ts";

import type {
  EntityManager,
  EventSubscriber,
  FlushEventArgs,
  TransactionEventArgs,
} from "@mikro-orm/core";

/**
 * Clears the VFS attribute cache once a transaction that creates or removes filesystem entries has committed.
 *
 * A replaced file keeps its path, so its old size and modification time would otherwise be served until they expire.
 * Media servers are told to rescan right after a download, and would miss the change.
 *
 * The whole cache is cleared, as the paths of removed entries are often unknown:
 * resetting a media item removes its entries without loading them, which doesn't trigger any entity events either.
 */
export class FileSystemEntryChangeSubscriber implements EventSubscriber {
  readonly #changedEntityManagers = new WeakSet<EntityManager>();

  public onFlush({ em, uow }: FlushEventArgs) {
    const hasChangedEntry = uow
      .getChangeSets()
      .some(
        ({ entity, type }) =>
          entity instanceof FileSystemEntry && type !== ChangeSetType.UPDATE,
      );

    const hasChangedCollection = uow
      .getCollectionUpdates()
      .some(
        ({ property }) => property.targetMeta?.root.class === FileSystemEntry,
      );

    if (hasChangedEntry || hasChangedCollection) {
      this.#changedEntityManagers.add(em);
    }
  }

  public afterTransactionCommit({ em }: TransactionEventArgs) {
    if (this.#changedEntityManagers.delete(em)) {
      attrCache.clear();
    }
  }

  public afterTransactionRollback({ em }: TransactionEventArgs) {
    this.#changedEntityManagers.delete(em);
  }
}
