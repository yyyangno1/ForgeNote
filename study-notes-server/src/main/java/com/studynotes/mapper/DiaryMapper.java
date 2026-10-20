package com.studynotes.mapper;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.studynotes.entity.Diary;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

import java.time.LocalDate;
import java.util.List;

@Mapper
public interface DiaryMapper extends BaseMapper<Diary> {

    @Select("SELECT diary_date FROM diary WHERE user_id = #{userId} AND diary_date BETWEEN #{startDate} AND #{endDate}")
    List<LocalDate> selectDiaryDatesByMonth(@Param("userId") Long userId,
                                            @Param("startDate") LocalDate startDate,
                                            @Param("endDate") LocalDate endDate);
}
