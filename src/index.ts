/** Forge function entry points: manifest `index.handler` and `index.backgroundFill`. */
import { appCaller, userCaller } from './backend/forgeClient';
import { allowedCloudIds } from './backend/guards';
import { backgroundFillHandler, type IssueUpdatedEvent } from './backend/backgroundFill';
import { forgeStore } from './backend/store';

export { handler } from './backend/resolver';

export const backgroundFill = (event: IssueUpdatedEvent, context: { installContext?: string; cloudId?: string }) =>
  backgroundFillHandler(event, context, {
    store: forgeStore,
    user: (accountId) => userCaller(accountId),
    app: appCaller(),
    allowedCloudIds: allowedCloudIds(),
  });
