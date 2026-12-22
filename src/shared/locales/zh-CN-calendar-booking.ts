/**
 * Chinese copy for the public booking page and confirmation email.
 */
import type { CalendarBookingCopy } from './en-US-calendar-booking'

export const ZH_CN_CALENDAR_BOOKING: CalendarBookingCopy = {
  minutes: '分钟',
  empty: '未来两周暂无可预约时段。',
  name: '您的姓名',
  email: '邮箱（可选）',
  company: '公司',
  submit: '预约此时间',
  genericError: '无法预约该时间。',
  conflictError: '该时段刚被预约，请选择其他时间。',
  invalidError: '该时间无法预约，请选择其他时间。',
  saveFailed: '预约保存失败。',
  success: '已预约：{when}。',
  successMeta: '已将日历事件添加到主办人的日历。',
  emailSubject: '预约确认：{title}',
  emailBody: '您已成功预约 {title}，时间为 {when}。',
}