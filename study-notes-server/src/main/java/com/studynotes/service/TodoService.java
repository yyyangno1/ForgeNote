package com.studynotes.service;

import com.baomidou.mybatisplus.core.metadata.IPage;
import com.studynotes.dto.TodoDTO;
import com.studynotes.entity.Todo;

import java.util.List;

public interface TodoService {
    Todo createTodo(Long userId, TodoDTO dto);
    Todo updateTodo(Long userId, Long id, TodoDTO dto);
    void deleteTodo(Long userId, Long id);
    Todo toggleComplete(Long userId, Long id);
    IPage<Todo> getTodoList(Long userId, Integer status, Integer page, Integer size);
    List<Todo> getTodayTodos(Long userId);
}
