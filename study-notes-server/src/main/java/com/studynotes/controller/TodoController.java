package com.studynotes.controller;

import com.baomidou.mybatisplus.core.metadata.IPage;
import com.studynotes.common.Result;
import com.studynotes.common.UserContext;
import com.studynotes.dto.TodoDTO;
import com.studynotes.entity.Todo;
import com.studynotes.service.TodoService;
import jakarta.validation.Valid;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.web.bind.annotation.*;

import java.util.List;

@RestController
@RequestMapping("/api/todo")
public class TodoController {

    @Autowired
    private TodoService todoService;

    @PostMapping
    public Result<Todo> createTodo(@Valid @RequestBody TodoDTO dto) {
        Long userId = UserContext.getUserId();
        return Result.success(todoService.createTodo(userId, dto));
    }

    @PutMapping("/{id}")
    public Result<Todo> updateTodo(@PathVariable Long id, @RequestBody TodoDTO dto) {
        Long userId = UserContext.getUserId();
        return Result.success(todoService.updateTodo(userId, id, dto));
    }

    @DeleteMapping("/{id}")
    public Result<Void> deleteTodo(@PathVariable Long id) {
        Long userId = UserContext.getUserId();
        todoService.deleteTodo(userId, id);
        return Result.success();
    }

    @PutMapping("/{id}/complete")
    public Result<Todo> toggleComplete(@PathVariable Long id) {
        Long userId = UserContext.getUserId();
        return Result.success(todoService.toggleComplete(userId, id));
    }

    @GetMapping("/list")
    public Result<IPage<Todo>> getTodoList(@RequestParam(required = false) Integer status,
                                           @RequestParam(defaultValue = "1") Integer page,
                                           @RequestParam(defaultValue = "20") Integer size) {
        Long userId = UserContext.getUserId();
        return Result.success(todoService.getTodoList(userId, status, page, size));
    }

    @GetMapping("/today")
    public Result<List<Todo>> getTodayTodos() {
        Long userId = UserContext.getUserId();
        return Result.success(todoService.getTodayTodos(userId));
    }
}
