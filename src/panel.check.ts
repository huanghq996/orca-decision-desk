// `orca plugin check` 每个场景渲染一次面板，worker 读本仓库真实的 config/policy.yaml。
import { defineCheck } from 'orca/testing'

export default defineCheck({
  dark: { theme: 'dark' },
  light: { theme: 'light' },
})
