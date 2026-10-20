package com.studynotes.service.impl;

import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.metadata.IPage;
import com.baomidou.mybatisplus.extension.plugins.pagination.Page;
import com.studynotes.common.BusinessException;
import com.studynotes.dto.TodoDTO;
import com.studynotes.entity.Todo;
import com.studynotes.mapper.TodoMapper;
import com.studynotes.service.TodoService;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.List;

@Service
public class TodoServiceImpl implements TodoService {

    @Autowired
    private TodoMapper todoMapper;

    @Override
    public Todo createTodo(Long userId, TodoDTO dto) {
        Todo todo = new Todo();
        todo.setUserId(userId);
        todo.setContent(dto.getContent());
        todo.setPriority(dto.getPriority() != null ? dto.getPriority() : 2);
        todo.setDueDate(dto.getDueDate());
        todo.setStatus(0);
        todo.setCreatedAt(LocalDateTime.now());
        todo.setUpdatedAt(LocalDateTime.now());
        todoMapper.insert(todo);
        return todo;
    }

    @Override
    public Todo updateTodo(Long userId, Long id, TodoDTO dto) {
        Todo todo = getTodoAndCheckPermission(userId, id);
        todo.setContent(dto.getContent());
        if (dto.getPriority() != null) {
            todo.setPriority(dto.getPriority());
        }
        todo.setDueDate(dto.getDueDate());
        todo.setUpdatedAt(LocalDateTime.now());
        todoMapper.updateById(todo);
        return todo;
    }

    @Override
    public void deleteTodo(Long userId, Long id) {
        getTodoAndCheckPermission(userId, id);
        todoMapper.deleteById(id);
    }

    @Override
    public Todo toggleComplete(Long userId, Long id) {
        Todo todo = getTodoAndCheckPermission(userId, id);
        if (todo.getStatus() == 0) {
            todo.setStatus(1);
            todo.setCompletedAt(LocalDateTime.now());
        } else {
            todo.setStatus(0);
            todo.setCompletedAt(null);
        }
        todo.setUpdatedAt(LocalDateTime.now());
        todoMapper.updateById(todo);
        return todo;
    }

    @Override
    public IPage<Todo> getTodoList(Long userId, Integer status, Integer page, Integer size) {
        Page<Todo> pageParam = new Page<>(page, size);
        LambdaQueryWrapper<Todo> wrapper = new LambdaQueryWrapper<>();
        wrapper.eq(Todo::getUserId, userId);
        if (status != null) {
            wrapper.eq(Todo::getStatus, status);
        }
        wrapper.orderByAsc(Todo::getStatus)
               .orderByDesc(Todo::getPriority)
               .orderByDesc(Todo::getCreatedAt);
        return todoMapper.selectPage(pageParam, wrapper);
    }

    @Override
    public List<Todo> getTodayTodos(Long userId) {
        LocalDate today = LocalDate.now();
        LambdaQueryWrapper<Todo> wrapper = new LambdaQueryWrapper<>();
        wrapper.eq(Todo::getUserId, userId)
               .eq(Todo::getStatus, 0)
               .and(w -> w.isNull(Todo::getDueDate)
                        .or()
                        .le(Todo::getDueDate, today))
               .orderByDesc(Todo::getPriority)
               .orderByAsc(Todo::getCreatedAt);
        return todoMapper.selectList(wrapper);
    }

    private Todo getTodoAndCheckPermission(Long userId, Long id) {
        Todo todo = todoMapper.selectById(id);
        if (todo == null) {
            throw new BusinessException("待办不存在");
        }
        if (!todo.getUserId().equals(userId)) {
            throw new BusinessException(403, "无权操作");
        }
        return todo;
    }
}
