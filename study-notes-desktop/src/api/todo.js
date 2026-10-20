import request from './request'
import { isLocalMode } from '@/config/storage'
import { createTodoClient } from '@/utils/todo-client.mjs'

export const todoApi = createTodoClient(request, { local: isLocalMode })
