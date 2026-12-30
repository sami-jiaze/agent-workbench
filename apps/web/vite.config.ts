import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [vue()],
  server: {
    proxy: {
      // 浏览器只连自己的域名，/api 由 Vite 转发给 BFF。
      // 好处：没有跨域、没有 CORS 预检、前端代码里不出现任何后端地址。
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: true,
      },
    },
  },
})
