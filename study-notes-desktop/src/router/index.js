import { createRouter, createWebHashHistory } from 'vue-router'
import { useUserStore } from '@/store/user'
import { isLocalMode } from '@/config/storage'
import { bindActionNavigation } from '@/utils/action-navigation.mjs'

const routes = [
  {
    path: '/login',
    name: 'Login',
    component: () => import('@/views/Login.vue')
  },
  {
    path: '/',
    component: () => import('@/views/Layout.vue'),
    redirect: '/home',
    children: [
      {
        path: 'home',
        name: 'Home',
        component: () => import('@/views/Home.vue'),
        meta: { title: '首页' }
      },
      {
        path: 'calendar',
        name: 'Calendar',
        component: () => import('@/views/Calendar.vue'),
        meta: { title: '日历' }
      },
      {
        path: 'diary/:date',
        name: 'DiaryEdit',
        component: () => import('@/views/DiaryEdit.vue'),
        meta: { title: '日记编辑' }
      },
      {
        path: 'diary-list',
        name: 'DiaryList',
        component: () => import('@/views/DiaryList.vue'),
        meta: { title: '日记列表' }
      },
      {
        path: 'todo',
        name: 'Todo',
        component: () => import('@/views/Todo.vue'),
        meta: { title: '待办清单' }
      },
      {
        path: 'learning-list',
        name: 'LearningList',
        component: () => import('@/views/LearningList.vue'),
        meta: { title: '学习清单' }
      },
      {
        path: 'settings',
        name: 'Settings',
        component: isLocalMode ? () => import('@/views/LocalSettings.vue') : () => import('@/views/Settings.vue'),
        meta: { title: '设置' }
      }
    ]
  }
]

const router = createRouter({
  history: createWebHashHistory(),
  routes
})
bindActionNavigation(router)

// 路由守卫
router.beforeEach((to, from, next) => {
  if (isLocalMode) { next(to.path === '/login' ? '/home' : undefined); return }
  const userStore = useUserStore()
  if (to.path !== '/login' && !userStore.token) {
    next('/login')
  } else if (to.path === '/login' && userStore.token && to.query.logout !== '1') {
    next('/home')
  } else {
    next()
  }
})

export default router
