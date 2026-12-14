/** Keep general independent questions cheap; explicit follow-ups need the
 * bounded history even when they do not require Company Brain answers. */
export function needsDiscussionHistory(message:string,companyScope:boolean){
  return companyScope||/(?:\b(?:continue|previous|earlier|above|that|those|this (?:answer|reply|draft)|make it|revise it|shorten it|expand it)\b|继续|刚才|上一[条轮次]|上面|这[条段份个](?:回复|回答|文案|草稿)?|再(?:短|长|详细)|缩短|改写)/i.test(message);
}
