import type { Connection } from 'mongoose';

const ACCESS_DRAIN_MS = 10_000;

export async function processWorkspaceDeletion(connection: Connection) {
  const jobs = connection.collection('workspace_deletions');
  const job = await jobs.findOne(
    {
      status: 'pending',
      requestedAt: { $lte: new Date(Date.now() - ACCESS_DRAIN_MS) },
    },
    { sort: { requestedAt: 1 } },
  );
  if (!job) return false;

  const workspaceId = job['workspaceId'];
  const invitations = connection.collection('invitations');
  const invitationIds = await invitations
    .find({ workspaceId }, { projection: { _id: 1 } })
    .map(({ _id }) => _id)
    .toArray();

  if (invitationIds.length > 0) {
    await connection.collection('outbox').updateMany(
      {
        subjectId: { $in: invitationIds },
        kind: 'invitation',
        state: { $in: ['pending', 'queued'] },
      },
      { $set: { state: 'expired', payload: null } },
    );
  }

  for (const collectionName of [
    'office_join_tickets',
    'office_messages',
    'space_messages',
    'invitations',
    'memberships',
    'offices',
  ]) {
    await connection.collection(collectionName).deleteMany({ workspaceId });
  }
  await connection.collection('operations').deleteMany({ 'result.workspace.id': workspaceId });

  await connection.transaction(
    async (session) => {
      const workspace = await connection
        .collection('workspaces')
        .findOne({ _id: workspaceId, status: 'deleting', ownerId: job['ownerId'] }, { session });
      if (workspace) {
        await connection
          .collection('users')
          .updateOne(
            { _id: job['ownerId'], ownedWorkspaceCount: { $gt: 0 } },
            { $inc: { ownedWorkspaceCount: -1 } },
            { session },
          );
        await connection.collection('workspaces').deleteOne({ _id: workspaceId }, { session });
      }
      await jobs.updateOne(
        { _id: job['_id'], status: 'pending' },
        { $set: { status: 'complete', completedAt: new Date() } },
        { session },
      );
    },
    {
      readConcern: { level: 'snapshot' },
      writeConcern: { w: 'majority', wtimeout: 5000 },
      readPreference: 'primary',
      maxCommitTimeMS: 5000,
    },
  );

  return true;
}
