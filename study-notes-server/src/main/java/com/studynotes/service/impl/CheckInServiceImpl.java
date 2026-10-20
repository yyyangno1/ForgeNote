package com.studynotes.service.impl;

import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.studynotes.entity.CheckIn;
import com.studynotes.mapper.CheckInMapper;
import com.studynotes.service.CheckInService;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.YearMonth;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

@Service
public class CheckInServiceImpl implements CheckInService {

    @Autowired
    private CheckInMapper checkInMapper;

    @Override
    public CheckIn checkIn(Long userId, LocalDate date) {
        if (date == null) {
            date = LocalDate.now();
        }

        LambdaQueryWrapper<CheckIn> wrapper = new LambdaQueryWrapper<>();
        wrapper.eq(CheckIn::getUserId, userId)
               .eq(CheckIn::getCheckDate, date);
        CheckIn existing = checkInMapper.selectOne(wrapper);

        if (existing != null) {
            return existing;
        }

        CheckIn checkIn = new CheckIn();
        checkIn.setUserId(userId);
        checkIn.setCheckDate(date);
        checkIn.setCheckTime(LocalDateTime.now());
        checkIn.setCreatedAt(LocalDateTime.now());
        checkInMapper.insert(checkIn);
        return checkIn;
    }

    @Override
    public boolean isCheckedInToday(Long userId) {
        LocalDate today = LocalDate.now();
        LambdaQueryWrapper<CheckIn> wrapper = new LambdaQueryWrapper<>();
        wrapper.eq(CheckIn::getUserId, userId)
               .eq(CheckIn::getCheckDate, today);
        return checkInMapper.selectCount(wrapper) > 0;
    }

    @Override
    public Map<String, Object> getCheckInStats(Long userId) {
        List<LocalDate> allDates = checkInMapper.selectAllCheckInDates(userId);
        Map<String, Object> stats = new HashMap<>();

        int totalDays = allDates.size();
        int streakDays = 0;

        if (!allDates.isEmpty()) {
            // 计算连续打卡天数
            LocalDate today = LocalDate.now();
            // 从今天或昨天开始往前数
            LocalDate checkDate = today;
            if (!allDates.contains(today)) {
                // 如果今天没打卡，从昨天开始算
                checkDate = today.minusDays(1);
            }

            while (allDates.contains(checkDate)) {
                streakDays++;
                checkDate = checkDate.minusDays(1);
            }
        }

        stats.put("totalDays", totalDays);
        stats.put("streakDays", streakDays);
        stats.put("checkedToday", isCheckedInToday(userId));
        return stats;
    }

    @Override
    public List<LocalDate> getCheckInCalendar(Long userId, Integer year, Integer month) {
        YearMonth yearMonth = YearMonth.of(year, month);
        LocalDate startDate = yearMonth.atDay(1);
        LocalDate endDate = yearMonth.atEndOfMonth();
        return checkInMapper.selectCheckInDatesByRange(userId, startDate, endDate);
    }
}
