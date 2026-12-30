// The order is the serialization point. A group always covers all of its
// outbound parcels. Proposals have no effect on ordinary delivery until approved.
export const combinedEvent =
  "action IN ('combined_propose','combined_approve','combined_book','combined_cancel','combined_deliver','combined_fail','combined_retry','combined_return_to_origin','combined_receive_return')";
export const latestCombined = (field: 'action' | 'id') =>
  `(SELECT ${field} FROM parcel_operation_events WHERE order_id=? AND ${combinedEvent} ORDER BY created_at DESC,id DESC LIMIT 1)`;
export const noCombinedApproval = `COALESCE(${latestCombined('action')},'')<>'combined_approve'`;
export const noSharedBooking = `NOT EXISTS(SELECT 1 FROM parcel_operation_events WHERE order_id=? AND action='combined_book')`;
