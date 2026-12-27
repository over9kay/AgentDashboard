import {useCompatibility, useOrbit} from '../../app/client'
import {studio} from '../../../integrations/remote/studio'
import {supports} from '../../shared/contract.ts'

/** What the owner may decide from this screen. On This PC that is everything, on the website what they switched on there. */
export function useAllowed(): {review: boolean; permit: boolean} {
 const {db} = useOrbit()
 const status = useCompatibility()
 if (!studio) return {review: true, permit: true}
 return {
  review: supports(status, 'remoteReview') && db.remoteControl?.review === true,
  permit: supports(status, 'remoteApprovals') && db.remoteControl?.approvals === true
 }
}
