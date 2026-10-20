package com.studynotes.controller;

import com.studynotes.common.Result;
import com.studynotes.common.UserContext;
import com.studynotes.entity.CheckIn;
import com.studynotes.service.CheckInService;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.web.bind.annotation.*;

import java.time.LocalDate;
import java.util.List;
import java.util.Map;

@RestController
@RequestMapping("/api/checkin")
public class CheckInController {

    @Autowired
    private CheckInService checkInService;

    @PostMapping
    public Result<CheckIn> checkIn(@RequestParam(required = false) @DateTimeFormat(pattern = "yyyy-MM-dd") LocalDate date) {
        Long userId = UserContext.getUserId();
        return Result.success(checkInService.checkIn(userId, date));
    }

    @GetMapping("/status")
    public Result<Boolean> isCheckedInToday() {
        Long userId = UserContext.getUserId();
        return Result.success(checkInService.isCheckedInToday(userId));
    }

    @GetMapping("/stats")
    public Result<Map<String, Object>> getCheckInStats() {
        Long userId = UserContext.getUserId();
        return Result.success(checkInService.getCheckInStats(userId));
    }

    @GetMapping("/calendar")
    public Result<List<LocalDate>> getCheckInCalendar(@RequestParam Integer year,
                                                      @RequestParam Integer month) {
        Long userId = UserContext.getUserId();
        return Result.success(checkInService.getCheckInCalendar(userId, year, month));
    }
}
