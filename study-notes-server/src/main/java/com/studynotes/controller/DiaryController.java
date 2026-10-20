package com.studynotes.controller;

import com.baomidou.mybatisplus.core.metadata.IPage;
import com.studynotes.common.Result;
import com.studynotes.common.UserContext;
import com.studynotes.dto.DiaryDTO;
import com.studynotes.entity.Diary;
import com.studynotes.service.DiaryService;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.web.bind.annotation.*;
import jakarta.validation.Valid;

import java.time.LocalDate;
import java.util.List;

@RestController
@RequestMapping("/api/diary")
public class DiaryController {

    @Autowired
    private DiaryService diaryService;

    @PostMapping
    public Result<Diary> saveOrUpdateDiary(@Valid @RequestBody DiaryDTO dto) {
        Long userId = UserContext.getUserId();
        return Result.success(diaryService.saveOrUpdateDiary(userId, dto));
    }

    @GetMapping("/{date}")
    public Result<Diary> getDiaryByDate(@PathVariable @DateTimeFormat(pattern = "yyyy-MM-dd") LocalDate date) {
        Long userId = UserContext.getUserId();
        return Result.success(diaryService.getDiaryByDate(userId, date));
    }

    @GetMapping("/list")
    public Result<IPage<Diary>> getDiaryList(@RequestParam(defaultValue = "1") Integer page,
                                             @RequestParam(defaultValue = "10") Integer size) {
        Long userId = UserContext.getUserId();
        return Result.success(diaryService.getDiaryList(userId, page, size));
    }

    @GetMapping("/calendar")
    public Result<List<LocalDate>> getDiaryCalendar(@RequestParam Integer year,
                                                    @RequestParam Integer month) {
        Long userId = UserContext.getUserId();
        return Result.success(diaryService.getDiaryCalendar(userId, year, month));
    }

    @DeleteMapping("/{id}")
    public Result<Void> deleteDiary(@PathVariable Long id) {
        Long userId = UserContext.getUserId();
        diaryService.deleteDiary(userId, id);
        return Result.success();
    }

    @GetMapping("/search")
    public Result<List<Diary>> searchDiary(@RequestParam String keyword) {
        Long userId = UserContext.getUserId();
        return Result.success(diaryService.searchDiary(userId, keyword));
    }
}
