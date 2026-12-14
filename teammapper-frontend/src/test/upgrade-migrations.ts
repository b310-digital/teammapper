import type { DataMigration } from '../app/core/services/map-backend/local/map-format';
import {
  nodeEntries,
  nodesMapOf,
} from '../app/core/services/map-sync/yjs-utils';

// Only the second production build in the upgrade test includes these steps.
export const DATA_MIGRATIONS: readonly DataMigration[] = [2, 3].map(
  formatNumber => ({
    formatNumber,
    migrate(doc) {
      for (const [, node] of nodeEntries(nodesMapOf(doc))) {
        if (node.get('isRoot'))
          node.set('name', node.get('name') + ' v' + formatNumber);
      }
    },
  })
);
