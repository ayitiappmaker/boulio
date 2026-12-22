import type { CommunityAdminProfile } from '@/lib/adminCommunity';

type Props = {
  profileId: string;
  disabled?: boolean;
  onChanged: (profile: CommunityAdminProfile) => void;
};

export default function CommunityProfileImage(_props: Props) {
  return null;
}
