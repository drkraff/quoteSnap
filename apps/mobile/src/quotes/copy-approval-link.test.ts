import {
  COPY_APPROVAL_LINK_ALREADY,
  COPY_APPROVAL_LINK_COPIED,
  COPY_APPROVAL_LINK_OFFLINE,
  approvalPhoneOk,
  copyApprovalMessage,
  planAfterApprovalSend,
  planCopyApprovalLink,
} from './copy-approval-link';

describe('planCopyApprovalLink', () => {
  it('copies a link already stored on the phone', () => {
    const plan = planCopyApprovalLink({
      storedUrl: ' https://vela.example/q/abc ',
      serverId: null,
      online: false,
    });
    expect(plan).toEqual({ action: 'copy', url: 'https://vela.example/q/abc' });
    expect(copyApprovalMessage(plan)).toBe(COPY_APPROVAL_LINK_COPIED);
  });

  it('does not invent a link while offline, and does not require a phone', () => {
    expect(approvalPhoneOk('123')).toBe(false);
    expect(approvalPhoneOk('+972501234567')).toBe(true);
    expect(approvalPhoneOk(null)).toBe(false);
    expect(approvalPhoneOk('   ')).toBe(false);
    expect(
      planCopyApprovalLink({
        storedUrl: '  ',
        serverId: null,
        online: true,
      }).action,
    ).toBe('need_sync');
    const offline = planCopyApprovalLink({
      serverId: 'srv-1',
      online: false,
    });
    expect(offline.action).toBe('offline');
    expect(copyApprovalMessage(offline)).toBe(COPY_APPROVAL_LINK_OFFLINE);
    expect(
      planCopyApprovalLink({
        serverId: 'srv-1',
        online: true,
      }),
    ).toEqual({ action: 'request' });
  });

  it('asks the server once when nothing is stored, even without a phone', () => {
    expect(
      planCopyApprovalLink({
        serverId: 'srv-1',
        online: true,
      }),
    ).toEqual({ action: 'request' });
  });

  it('says the link cannot be reissued when the snapshot already exists', () => {
    const plan = planAfterApprovalSend({ alreadyIssued: true });
    expect(plan.action).toBe('already_issued');
    expect(copyApprovalMessage(plan)).toBe(COPY_APPROVAL_LINK_ALREADY);
    expect(planAfterApprovalSend({ approvalUrl: 'https://vela.example/q/tok' })).toEqual({
      action: 'copy',
      url: 'https://vela.example/q/tok',
    });
    expect(planAfterApprovalSend({}).action).toBe('failed');
  });
});
