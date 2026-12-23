// [TR] BLG-IA-0004: hiç yazılmayan max_allowed_tier / reputation_history modelde ve yanıtta yok.
const User = require('../../backend/scripts/models/User');

describe('User dead reputation fields', () => {
  it('are absent from the schema', () => {
    expect(User.schema.path('max_allowed_tier')).toBeUndefined();
    expect(User.schema.path('reputation_history')).toBeUndefined();
  });

  it('are absent from the public profile, also for a banned wallet', () => {
    const user = new User({ wallet_address: `0x${'ab'.repeat(20)}`, is_banned: true, consecutive_bans: 2 });
    const profile = user.toPublicProfile();
    expect(profile).not.toHaveProperty('max_allowed_tier');
    expect(profile).not.toHaveProperty('reputation_history');
    expect(profile).toMatchObject({ is_banned: true, consecutive_bans: 2 });
  });
});
