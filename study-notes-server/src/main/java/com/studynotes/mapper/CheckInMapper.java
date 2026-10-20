package com.studynotes.mapper;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.studynotes.entity.CheckIn;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

import java.time.LocalDate;
import java.util.List;

@Mapper
public interface CheckInMapper extends BaseMapper<CheckIn> {

    @Select("SELECT check_date FROM check_in WHERE user_id = #{userId} AND check_date BETWEEN #{startDate} AND #{endDate} ORDER BY check_date")
    List<LocalDate> selectCheckInDatesByRange(@Param("userId") Long userId,
                                              @Param("startDate") LocalDate startDate,
                                              @Param("endDate") LocalDate endDate);

    @Select("SELECT check_date FROM check_in WHERE user_id = #{userId} ORDER BY check_date DESC")
    List<LocalDate> selectAllCheckInDates(@Param("userId") Long userId);
}
